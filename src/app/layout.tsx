import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import type { ReactNode } from "react";
import "./globals.css";
import { ScribiqOffline } from "@/components/scribiq/offline";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter" });

const description = "Handwritten notes in your browser - unlimited notebooks, works offline, free.";

export const metadata: Metadata = {
  title: "Scribiq",
  description,
  applicationName: "Scribiq",
  icons: {
    icon: [
      { url: "/scribiq-favicon.png", type: "image/png" },
      { url: "/scribiq-icon.png", type: "image/png" },
    ],
    apple: "/scribiq-apple-icon.png",
  },
  openGraph: { title: "Scribiq", description, siteName: "Scribiq", images: ["/scribiq-icon.png"], type: "website" },
};

export const viewport: Viewport = { themeColor: "#0b1020" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} h-full antialiased`}>
      <body className="min-h-full font-[family-name:var(--font-inter)]">
        <ScribiqOffline />
        {children}
      </body>
    </html>
  );
}
