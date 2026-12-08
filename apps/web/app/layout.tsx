import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Veritas50 Parent Console",
  description: "AI agent payment guarantee & credit score dashboard",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ja">
      <body>{children}</body>
    </html>
  );
}
