import "./globals.css";
import ServiceWorkerRegister from "@/components/ServiceWorkerRegister";
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="ko"><body><ServiceWorkerRegister />{children}</body></html>;
}
