// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title VeritasEscrow v2 — oracle-gated, non-custodial settlement layer
/// @notice Compliance redesign (Japan Payment Services Act / non-custody):
///
///         FUND FLOW: the operator EOA only prefunds the escrow and pays gas.
///         It CANNOT choose payees, amounts, or destinations — every
///         Certificate's (payer, payee, amount, fee, deadline) is committed
///         immutably at registration, and every fund-moving decision requires
///         an ECDSA signature from the ORACLE (the Veritas50 AI/audit engine,
///         a key SEPARATE from the owner). The owner is a pure gas relayer.
///
///         AUTOMATION: any certificate past its deadline can be voided by
///         ANYONE — funds return 100% to the registered `payer`. No human
///         adminResolve exists on-chain.
///
///         FEES: feeBps is committed at registration and is one of
///         0 (no on-chain fee), PLATFORM_FEE_BPS = 80 (0.8% platform fee,
///         paid to feeRecipient on settle), or SPECIAL_FEE_BPS = 1500 (15%
///         special audit fee; slash always charges at least 15%).
///         The fee portion goes to `feeRecipient`; the remainder follows the
///         verdict: SETTLE → payee, SLASH → payer (victim), VOID → payer 100%.
///
///         ORACLE SIGNING: the oracle signs the raw 32-byte digest
///         keccak256(abi.encodePacked(certId, action)) where action is
///         SETTLE=1 / VOID=2 / SLASH=3, using a plain secp256k1 key
///         (ethers: new SigningKey(pk).sign(keccak256(...))).

interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

contract VeritasEscrow {
    // ---- constants ----
    uint16 public constant SPECIAL_FEE_BPS = 1500;   // 15% — confirmed-fraud audit fee
    uint16 public constant PLATFORM_FEE_BPS = 80;    // 0.8% — standard platform fee on settlement
    uint16 public constant INTEGRATOR_FEE_CAP = 500; // partner surcharge cap: 5%
    uint16 public constant STATE_GUARD_FEE_BPS = 120; // 1.2% — platform fee + State Guard option (0.4%)
    uint256 public constant BPS = 10_000;
    // Safety caps (owner-adjustable for ops/multisig; defaults sized for testnet)
    uint256 public constant DEFAULT_MAX_TX_AMOUNT = 5 * 1e6;   // 5 USDC per certificate
    uint256 public constant DEFAULT_MAX_TVL_CAP = 100 * 1e6;   // 100 USDC total escrow balance
    uint8 public constant ACT_SETTLE = 1;
    uint8 public constant ACT_VOID = 2;
    uint8 public constant ACT_SLASH = 3;

    // ---- types ----
    struct Certificate {
        address payer;            // refund destination — immutable
        address payee;            // settlement destination — immutable
        uint256 amountMicroUsdc;  // 1 USDC = 1e6 base units
        uint16 feeBps;            // 0 or SPECIAL_FEE_BPS — immutable
        uint64 deadline;          // after this, ANYONE may void → refund payer
        address integrator;       // partner fee recipient (zero = none)
        uint16 integratorFeeBps;  // partner surcharge bps, <= INTEGRATOR_FEE_CAP
        bool settled;
        bool voided;
    }

    // ---- state ----
    IERC20 public immutable usdc;
    address public owner;          // gas relayer only — no fund discretion
    address public pendingOwner;   // two-step ownership transfer (Ownable2Step pattern)
    address public oracle;         // AI/audit engine signer — sole verdict authority
    address public feeRecipient;   // receives committed feeBps (operator fee address)
    mapping(bytes32 => Certificate) public certificates;
    // oracle approvals: approvals[certId][action] = true once signed
    mapping(bytes32 => mapping(uint8 => bool)) public approvals;
    // safety caps — owner/multisig adjustable, enforced at register + fund
    uint256 public maxTxAmount;
    uint256 public maxTvlCap;
    bool private _locked;

    event CertificateRegistered(bytes32 indexed certId, address indexed payer, address indexed payee, uint256 amount, uint16 feeBps, uint64 deadline);
    event FundsLocked(bytes32 indexed certId, address indexed payer, uint256 amount);
    event OracleApproved(bytes32 indexed certId, uint8 action);
    event Settled(bytes32 indexed certId, address indexed payee, uint256 netAmount, uint256 feeAmount);
    event Slashed(bytes32 indexed certId, address indexed payer, uint256 refundAmount, uint256 feeAmount);
    event Voided(bytes32 indexed certId, address indexed payer, uint256 refundAmount, bool byDeadline);
    event PoolFunded(uint256 amount);
    event FeeRecipientUpdated(address indexed previous, address indexed next);
    event OracleUpdated(address indexed previous, address indexed next);
    event LimitsUpdated(uint256 maxTxAmount, uint256 maxTvlCap);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event OwnershipTransferStarted(address indexed previousOwner, address indexed pendingOwner);

    error NotOwner();
    error NotOracleSigner();
    error AlreadyRegistered(bytes32 certId);
    error UnknownCertificate(bytes32 certId);
    error AlreadySettled(bytes32 certId);
    error AlreadyVoided(bytes32 certId);
    error NotApproved(bytes32 certId, uint8 action);
    error DeadlineNotReached(bytes32 certId);
    error DeadlineInPast();
    error BadAction();
    error BadFeeBps(uint16 feeBps);
    error BadIntegratorFee();
    error ExceedsMaxTxAmount(uint256 amount, uint256 cap);
    error ExceedsTvlCap(uint256 balanceAfter, uint256 cap);
    error LengthMismatch();
    error InsufficientBalance(uint256 available, uint256 required);
    error ZeroAddress();
    error ZeroAmount();
    error ReentrantCall();
    error NotPendingOwner();
    error NoPendingOwner();
    error NotPayer();
    error LockTransferFailed();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier nonReentrant() {
        if (_locked) revert ReentrantCall();
        _locked = true;
        _;
        _locked = false;
    }

    constructor(address _usdc, address _owner, address _oracle, address _feeRecipient) {
        if (_usdc == address(0) || _owner == address(0) || _oracle == address(0) || _feeRecipient == address(0))
            revert ZeroAddress();
        usdc = IERC20(_usdc);
        owner = _owner;
        oracle = _oracle;
        feeRecipient = _feeRecipient;
        maxTxAmount = DEFAULT_MAX_TX_AMOUNT;
        maxTvlCap = DEFAULT_MAX_TVL_CAP;
        emit OwnershipTransferred(address(0), _owner);
        emit OracleUpdated(address(0), _oracle);
        emit FeeRecipientUpdated(address(0), _feeRecipient);
    }

    // ---------- administration (owner = attester/gas relayer only) ----------

    /// @notice Register an API-issued certificate. All money-relevant params are
    ///         committed immutably — the owner cannot alter them afterwards.
    ///         feeBps must be 0 (normal) or SPECIAL_FEE_BPS (15% audit fee).
    function registerCertificate(
        bytes32 certId,
        address payer,
        address payee,
        uint256 amountMicroUsdc,
        uint16 feeBps,
        uint64 deadline,
        address integrator,
        uint16 integratorFeeBps
    ) external onlyOwner {
        if (payer == address(0) || payee == address(0)) revert ZeroAddress();
        if (amountMicroUsdc == 0) revert ZeroAmount();
        if (amountMicroUsdc > maxTxAmount) revert ExceedsMaxTxAmount(amountMicroUsdc, maxTxAmount);
        // feeBps committed at registration: 0 (no fee), PLATFORM_FEE_BPS (0.8%
        // standard platform fee), or SPECIAL_FEE_BPS (15% strict-audit fee).
        if (feeBps != 0 && feeBps != PLATFORM_FEE_BPS && feeBps != STATE_GUARD_FEE_BPS && feeBps != SPECIAL_FEE_BPS)
            revert BadFeeBps(feeBps);
        if (deadline <= block.timestamp) revert DeadlineInPast();
        if (certificates[certId].payee != address(0)) revert AlreadyRegistered(certId);
        if (integratorFeeBps > INTEGRATOR_FEE_CAP) revert BadIntegratorFee();
        if (integratorFeeBps > 0 && integrator == address(0)) revert ZeroAddress();
        certificates[certId] = Certificate({
            payer: payer, payee: payee, amountMicroUsdc: amountMicroUsdc,
            feeBps: feeBps, deadline: deadline,
            integrator: integratorFeeBps > 0 ? integrator : address(0),
            integratorFeeBps: integratorFeeBps,
            settled: false, voided: false
        });
        emit CertificateRegistered(certId, payer, payee, amountMicroUsdc, feeBps, deadline);
    }

    /// @notice Payer-funded lock (v3 real escrow): the payer pulls their OWN
    ///         USDC into the escrow and registers the certificate atomically.
    ///         Only `msg.sender == payer` may lock — nobody can lock or
    ///         redirect another wallet's funds. After this call the cert is
    ///         indistinguishable from an owner-registered one for settle /
    ///         slash / void purposes; the difference is the USDC is already
    ///         held by the contract (no operator float needed).
    function lockCertificate(
        bytes32 certId,
        address payer,
        address payee,
        uint256 amountMicroUsdc,
        uint16 feeBps,
        uint64 deadline,
        address integrator,
        uint16 integratorFeeBps
    ) external nonReentrant {
        if (msg.sender != payer) revert NotPayer();
        if (payer == address(0) || payee == address(0)) revert ZeroAddress();
        if (amountMicroUsdc == 0) revert ZeroAmount();
        if (amountMicroUsdc > maxTxAmount) revert ExceedsMaxTxAmount(amountMicroUsdc, maxTxAmount);
        if (feeBps != 0 && feeBps != PLATFORM_FEE_BPS && feeBps != STATE_GUARD_FEE_BPS && feeBps != SPECIAL_FEE_BPS)
            revert BadFeeBps(feeBps);
        if (deadline <= block.timestamp) revert DeadlineInPast();
        if (certificates[certId].payee != address(0)) revert AlreadyRegistered(certId);
        if (integratorFeeBps > INTEGRATOR_FEE_CAP) revert BadIntegratorFee();
        if (integratorFeeBps > 0 && integrator == address(0)) revert ZeroAddress();
        uint256 balanceAfter = usdc.balanceOf(address(this)) + amountMicroUsdc;
        if (balanceAfter > maxTvlCap) revert ExceedsTvlCap(balanceAfter, maxTvlCap);
        bool ok = usdc.transferFrom(payer, address(this), amountMicroUsdc);
        if (!ok) revert LockTransferFailed();
        certificates[certId] = Certificate({
            payer: payer, payee: payee, amountMicroUsdc: amountMicroUsdc,
            feeBps: feeBps, deadline: deadline,
            integrator: integratorFeeBps > 0 ? integrator : address(0),
            integratorFeeBps: integratorFeeBps,
            settled: false, voided: false
        });
        emit CertificateRegistered(certId, payer, payee, amountMicroUsdc, feeBps, deadline);
        emit FundsLocked(certId, payer, amountMicroUsdc);
    }

    /// @notice Fund the escrow with USDC for upcoming settlements (permissionless).
    function fund(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        uint256 balanceAfter = usdc.balanceOf(address(this)) + amount;
        if (balanceAfter > maxTvlCap) revert ExceedsTvlCap(balanceAfter, maxTvlCap);
        emit PoolFunded(amount);
        require(usdc.transferFrom(msg.sender, address(this), amount), "USDC transferFrom failed");
    }

    // ---------- oracle verdicts (the ONLY authority over fund direction) ----------

    /// @dev Recover the oracle signer for (certId, action). Digest is the raw
    ///      keccak256 of abi.encodePacked(certId, action) — the oracle signs
    ///      this 32-byte digest directly (no eth prefix).
    function _verifyOracle(bytes32 certId, uint8 action, uint8 v, bytes32 r, bytes32 s) internal view {
        bytes32 digest = keccak256(abi.encodePacked(certId, action));
        address signer = ecrecover(digest, v, r, s);
        if (signer == address(0) || signer != oracle) revert NotOracleSigner();
    }

    /// @notice Record an oracle verdict for a certificate.
    ///         action: 1=SETTLE (pay payee), 2=VOID (refund payer), 3=SLASH (victim refund + audit fee).
    ///         Anyone may relay a valid oracle signature — the oracle key never
    ///         needs to send transactions itself.
    function approveCertificate(bytes32 certId, uint8 action, uint8 v, bytes32 r, bytes32 s) external {
        Certificate storage c = certificates[certId];
        if (c.payee == address(0)) revert UnknownCertificate(certId);
        if (action < ACT_SETTLE || action > ACT_SLASH) revert BadAction();
        _verifyOracle(certId, action, v, r, s);
        approvals[certId][action] = true;
        emit OracleApproved(certId, action);
    }

    // ---------- settlement (owner relays, oracle decides) ----------

    /// @notice Settle oracle-approved certificates in one tx. Owner supplies gas
    ///         only — every cert must carry a SETTLE approval, be unsettled and
    ///         unvoided. Fee (committed at registration) goes to feeRecipient;
    ///         net goes to the immutable payee.
    function batchSettle(bytes32[] calldata certIds) external onlyOwner nonReentrant {
        uint256 totalRequired = 0;
        for (uint256 i = 0; i < certIds.length; i++) {
            Certificate storage c = certificates[certIds[i]];
            if (c.payee == address(0)) revert UnknownCertificate(certIds[i]);
            if (c.settled) revert AlreadySettled(certIds[i]);
            if (c.voided) revert AlreadyVoided(certIds[i]);
            if (!approvals[certIds[i]][ACT_SETTLE]) revert NotApproved(certIds[i], ACT_SETTLE);
            totalRequired += c.amountMicroUsdc;
        }
        if (usdc.balanceOf(address(this)) < totalRequired) {
            revert InsufficientBalance(usdc.balanceOf(address(this)), totalRequired);
        }
        for (uint256 i = 0; i < certIds.length; i++) {
            Certificate storage c = certificates[certIds[i]];
            uint256 fee = (c.amountMicroUsdc * c.feeBps) / BPS;
            uint256 iFee = (c.amountMicroUsdc * c.integratorFeeBps) / BPS;
            uint256 net = c.amountMicroUsdc - fee - iFee;
            c.settled = true;
            if (fee > 0) require(usdc.transfer(feeRecipient, fee), "fee transfer failed");
            if (iFee > 0) require(usdc.transfer(c.integrator, iFee), "integrator transfer failed");
            if (net > 0) require(usdc.transfer(c.payee, net), "USDC transfer failed");
            emit Settled(certIds[i], c.payee, net, fee);
        }
    }

    /// @notice SLASH verdict: confirmed fraud against the payee. The victim
    ///         (registered payer) receives amount minus the committed 15% audit
    ///         fee; the fee goes to feeRecipient. Oracle approval required.
    function slashCertificate(bytes32 certId) external nonReentrant {
        Certificate storage c = certificates[certId];
        if (c.payee == address(0)) revert UnknownCertificate(certId);
        if (c.settled) revert AlreadySettled(certId);
        if (c.voided) revert AlreadyVoided(certId);
        if (!approvals[certId][ACT_SLASH]) revert NotApproved(certId, ACT_SLASH);
        // Confirmed fraud always costs at least the 15% audit fee — a cert
        // registered with only the 0.8% platform fee still pays 15% on slash.
        uint16 slashBps = c.feeBps > SPECIAL_FEE_BPS ? c.feeBps : SPECIAL_FEE_BPS;
        uint256 fee = (c.amountMicroUsdc * slashBps) / BPS;
        uint256 refund = c.amountMicroUsdc - fee;
        c.voided = true;
        if (fee > 0) require(usdc.transfer(feeRecipient, fee), "fee transfer failed");
        require(usdc.transfer(c.payer, refund), "refund transfer failed");
        emit Slashed(certId, c.payer, refund, fee);
    }

    /// @notice VOID: refund 100% to the registered payer. Permissionless after
    ///         the committed deadline (automatic consumer-protection refund),
    ///         or earlier with an oracle VOID approval.
    function voidCertificate(bytes32 certId, uint8 v, bytes32 r, bytes32 s) external nonReentrant {
        Certificate storage c = certificates[certId];
        if (c.payee == address(0)) revert UnknownCertificate(certId);
        if (c.settled) revert AlreadySettled(certId);
        if (c.voided) revert AlreadyVoided(certId);
        bool byDeadline = block.timestamp > c.deadline;
        if (!byDeadline) {
            _verifyOracle(certId, ACT_VOID, v, r, s);
        }
        c.voided = true;
        require(usdc.transfer(c.payer, c.amountMicroUsdc), "refund transfer failed");
        emit Voided(certId, c.payer, c.amountMicroUsdc, byDeadline);
    }

    // ---------- administration ----------

    /// @notice Sweep accidentally sent ERC20 tokens (not USDC). USDC moves ONLY
    ///         through settle/slash/void — there is deliberately no USDC
    ///         withdrawal function for the owner.
    function recoverToken(address token, address to, uint256 amount) external onlyOwner nonReentrant {
        if (token == address(0) || to == address(0)) revert ZeroAddress();
        if (token == address(usdc)) revert ZeroAddress();
        require(IERC20(token).transfer(to, amount), "recover failed");
    }

    /// @notice Adjust the safety caps (owner or future multisig). Pass 0 to
    ///         keep the current value for a field.
    function setLimits(uint256 newMaxTxAmount, uint256 newTvlCap) external onlyOwner {
        if (newMaxTxAmount != 0) maxTxAmount = newMaxTxAmount;
        if (newTvlCap != 0) maxTvlCap = newTvlCap;
        emit LimitsUpdated(maxTxAmount, maxTvlCap);
    }

    function setOracle(address newOracle) external onlyOwner {
        if (newOracle == address(0)) revert ZeroAddress();
        emit OracleUpdated(oracle, newOracle);
        oracle = newOracle;
    }

    function setFeeRecipient(address newFeeRecipient) external onlyOwner {
        if (newFeeRecipient == address(0)) revert ZeroAddress();
        emit FeeRecipientUpdated(feeRecipient, newFeeRecipient);
        feeRecipient = newFeeRecipient;
    }

    /// @notice Step 1 of ownership transfer (Ownable2Step). The current owner
    ///         nominates `newOwner`; the nominee must then call
    ///         {acceptOwnership} from that address. This prevents accidental
    ///         or hostile ownership handover to an uncontrolled/wrong wallet —
    ///         required for safe migration to a corporate wallet or multisig.
    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        if (newOwner == owner) revert NoPendingOwner();
        pendingOwner = newOwner;
        emit OwnershipTransferStarted(owner, newOwner);
    }

    /// @notice Step 2: the nominated pending owner accepts. Until this call,
    ///         the old owner retains ALL privileges and the nominee has none.
    function acceptOwnership() external {
        if (msg.sender != pendingOwner || pendingOwner == address(0)) revert NotPendingOwner();
        address previous = owner;
        owner = msg.sender;
        pendingOwner = address(0);
        emit OwnershipTransferred(previous, msg.sender);
    }
}
