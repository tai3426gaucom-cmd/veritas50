export const json = (r: { status: number; data: unknown }) => ({
  content: [{ type: "text" as const, text: JSON.stringify(r.data, null, 2) }],
  isError: r.status >= 400,
});
