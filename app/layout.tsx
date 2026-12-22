import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Parcel — Private file sharing",
  description: "Share a file up to 5 GB with a private pickup PIN. No sign-in needed to download. Transfers expire after five days.",
  referrer: "no-referrer",
  icons: { icon: "/favicon.svg" },
};

export default function RootLayout({children}: {children: React.ReactNode}) {
  return <html lang="en"><body>{children}</body></html>;
}
