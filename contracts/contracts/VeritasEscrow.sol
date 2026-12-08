// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title VeritasEscrow — batch settlement & guarantee pool for Veritas50 certificates
/// @notice Zero-custody settlement layer. Certificates are issued off-chain by the
///         Veritas50 core API after audit; this contract only settles certificates
///         that have passed audit, in batches, in USDC (6 decimals = micro-USDC units)
///         on Base (Base Sepolia for testing).
///
///         GAS POLICY: all batch settlement transactions are submitted by the
///         platform operator EOA (owner), so Base network gas fees are borne by
///         the platform — users enjoy a gasless experience on Base.
///         Cross-chain deposits arriving via LI.FI have their bridge/swap network
///         fees charged ON TOP to the depositor (see core API /v1/deposits/quote).
///
///         A special audit fee of 30–50% on anomalous certificates is skimmed into
///         the guarantee pool which backstops certified payouts.

interface IERC20 {
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

contract VeritasEscrow {
    // ---- constants ----
    uint16 public constant MIN_AUDIT_FEE_BPS = 3000; // 30%
    uint16 public constant MAX_AUDIT_FEE_BPS = 5000; // 50%
    uint256 public constant BPS = 10_000;

    // ---- types ----
    struct Certificate {
        address payee;
        uint256 amountMicroUsdc; // 1 USDC = 1e6 base units = 1 micro-USDC unit
        bool settled;
    }

    // ---- state ----
    IERC20 public immutable usdc;
    address public owner;
    mapping(bytes32 => Certificate) public certificates;
    uint256 public guaranteePool; // micro-USDC units accumulated from audit fees
    bool private _locked; // reentrancy guard

    event CertificateRegistered(bytes32 indexed certId, address indexed payee, uint256 amount);
    event BatchSettled(bytes32 indexed certId, address indexed payee, uint256 netAmount, uint256 feeAmount);
    event PoolFunded(uint256 amount);
    event PoolPaidOut(address indexed to, uint256 amount, string reason);
    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    error NotOwner();
    error AlreadyRegistered(bytes32 certId);
    error UnknownCertificate(bytes32 certId);
    error AlreadySettled(bytes32 certId);
    error FeeOutOfRange(uint16 feeBps);
    error LengthMismatch();
    error InsufficientBalance(uint256 available, uint256 required);
    error InsufficientPool(uint256 pool, uint256 requested);
    error ZeroAddress();
    error ZeroAmount();
    error ReentrantCall();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    /// @dev Reentrancy guard (checks-effects-interactions + mutex, defense in depth).
    modifier nonReentrant() {
        if (_locked) revert ReentrantCall();
        _locked = true;
        _;
        _locked = false;
    }

    constructor(address _usdc, address _owner) {
        if (_usdc == address(0) || _owner == address(0)) revert ZeroAddress();
        usdc = IERC20(_usdc);
        owner = _owner;
        emit OwnershipTransferred(address(0), _owner);
    }

    // ---------- administration (backend attester / owner only) ----------

    /// @notice Register an audit-cleared certificate for later batch settlement.
    ///         `certId` = keccak256 of the off-chain Veritas Certificate payload.
    function registerCertificate(bytes32 certId, address payee, uint256 amountMicroUsdc) external onlyOwner {
        if (payee == address(0)) revert ZeroAddress();
        if (amountMicroUsdc == 0) revert ZeroAmount();
        if (certificates[certId].payee != address(0)) revert AlreadyRegistered(certId);
        certificates[certId] = Certificate({ payee: payee, amountMicroUsdc: amountMicroUsdc, settled: false });
        emit CertificateRegistered(certId, payee, amountMicroUsdc);
    }

    /// @notice Fund the escrow with USDC for upcoming settlements.
    function fund(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        emit PoolFunded(amount);
        require(usdc.transferFrom(msg.sender, address(this), amount), "USDC transferFrom failed");
    }

    // ---------- batch settlement ----------

    /// @notice Settle a batch of audit-cleared certificates in one transaction.
    /// @param certIds   certificate IDs registered via registerCertificate
    /// @param feeBps    per-certificate special audit fee in basis points (3000–5000 = 30–50%)
    ///                 applied only to certificates flagged anomalous by the core API.
    /// @dev    Fee portion accrues to `guaranteePool`; the rest goes to the payee.
    ///         No funds move for unregistered/settled certificates — they revert instead
    ///         so a bad batch can never partially drain the escrow.
    // slither-disable-start reentrancy-no-eth
    // slither-disable-start calls-loop
    // slither-disable-start costly-loop
    // Guarded by nonReentrant + strict checks-effects-interactions; USDC (Base
    // official) performs no external callbacks, so re-entry is impossible.
    // The loop is the intended batch-settlement design: a single operator tx
    // settles N certificates (gas sponsored by the platform). Batch size is
    // bounded by block gas limit — callers chunk large backlogs.
    function batchSettle(bytes32[] calldata certIds, uint16[] calldata feeBps) external onlyOwner nonReentrant {
        if (certIds.length != feeBps.length) revert LengthMismatch();

        uint256 totalRequired = 0;
        for (uint256 i = 0; i < certIds.length; i++) {
            Certificate storage c = certificates[certIds[i]];
            if (c.payee == address(0)) revert UnknownCertificate(certIds[i]);
            if (c.settled) revert AlreadySettled(certIds[i]);
            if (feeBps[i] != 0 && (feeBps[i] < MIN_AUDIT_FEE_BPS || feeBps[i] > MAX_AUDIT_FEE_BPS))
                revert FeeOutOfRange(feeBps[i]);
            totalRequired += c.amountMicroUsdc;
        }
        if (usdc.balanceOf(address(this)) < totalRequired) {
            revert InsufficientBalance(usdc.balanceOf(address(this)), totalRequired);
        }

        for (uint256 i = 0; i < certIds.length; i++) {
            Certificate storage c = certificates[certIds[i]];
            uint256 fee = (c.amountMicroUsdc * feeBps[i]) / BPS;
            uint256 net = c.amountMicroUsdc - fee;
            c.settled = true;
            guaranteePool += fee;
            emit BatchSettled(certIds[i], c.payee, net, fee);
            if (net > 0) require(usdc.transfer(c.payee, net), "USDC transfer failed");
        }
    }
    // slither-disable-end costly-loop
    // slither-disable-end calls-loop
    // slither-disable-end reentrancy-no-eth

    // ---------- guarantee pool ----------

    /// @notice Pay out from the guarantee pool to cover a certified loss / dispute.
    function payoutFromPool(address to, uint256 amount, string calldata reason) external onlyOwner nonReentrant {
        if (to == address(0)) revert ZeroAddress();
        if (amount == 0) revert ZeroAmount();
        if (guaranteePool < amount) revert InsufficientPool(guaranteePool, amount);
        guaranteePool -= amount;
        emit PoolPaidOut(to, amount, reason);
        require(usdc.transfer(to, amount), "USDC transfer failed");
    }

    /// @notice Sweep accidentally sent ERC20 tokens (not USDC) — owner only.
    ///         Standard ERC20 tokens only (must return bool on transfer).
    function recoverToken(address token, address to, uint256 amount) external onlyOwner nonReentrant {
        if (token == address(0) || to == address(0)) revert ZeroAddress();
        if (token == address(usdc)) revert ZeroAddress(); // USDC moves only via settlement paths
        require(IERC20(token).transfer(to, amount), "recover failed");
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        emit OwnershipTransferred(owner, newOwner);
        owner = newOwner;
    }
}
