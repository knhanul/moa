import type { Metadata } from "next";
import "./globals.css";
import ServiceWorkerRegister from "@/components/ServiceWorkerRegister";
import OfflineSync from "@/components/OfflineSync";

export const metadata: Metadata = {
  title: "Moa",
  description: "생각과 자료를 모아두는 곳",
  manifest: "/manifest.json",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="ko">
      <body className="min-h-screen bg-white text-gray-900 antialiased">
        <ServiceWorkerRegister />
        <OfflineSync />
        {children}
      </body>
    </html>
  );
}
