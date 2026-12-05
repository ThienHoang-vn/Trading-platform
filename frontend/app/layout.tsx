import type { Metadata } from "next";

import "./globals.css";

export const metadata: Metadata = {
  title: "CME Synthetic Terminal",
  description:
    "Realtime synthetic CME futures charts built from delayed CME basis and live CFD quotes.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen bg-[#05080c] font-mono text-slate-200 antialiased">
        {children}
      </body>
    </html>
  );
}
