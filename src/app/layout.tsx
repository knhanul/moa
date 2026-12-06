import "./globals.css";
import ServiceWorkerRegister from "@/components/ServiceWorkerRegister";
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ko">
      <head>
        <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+KR:wght@400;500;600&family=Newsreader:opsz,wght@6..72,500;6..72,600&display=swap" />
      </head>
      <body><ServiceWorkerRegister />{children}</body>
    </html>
  );
}
