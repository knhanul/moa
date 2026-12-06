import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Moa",
  description: "생각과 자료를 모아두는 곳",
  manifest: "/manifest.json",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <body className="min-h-screen bg-background text-foreground antialiased">{children}</body>
    </html>
  );
}
