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
      { url: "/scribiq-favicon.png", type: "image/png", sizes: "32x32" },
      { url: "/scribiq-icon.png", type: "image/png", sizes: "512x512" },
    ],
    apple: "/scribiq-apple-icon.png",
  },
  openGraph: {
    title: "Scribiq",
    description,
    siteName: "Scribiq",
    images: [{ url: "/scribiq-og.jpg", width: 1200, height: 630, alt: "Scribiq" }],
    type: "website",
  },
  twitter: { card: "summary_large_image", title: "Scribiq", description, images: ["/scribiq-og.jpg"] },
};

// Matches the app's header bar in light and dark mode.
export const viewport: Viewport = {
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#18181b" },
  ],
};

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
