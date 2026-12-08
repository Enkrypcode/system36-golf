import type { Metadata, Viewport } from "next";
import "./globals.css";
import "./mobile.css";
import { KeepFocusedControlVisible } from "./keep-focused-control-visible";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
};
export const metadata: Metadata = {
  title: "EnkrypScore | Golf Scoring System",
  description: "EnkrypScore — Golf Scoring System for tournament operators.",
  icons: { icon: "/golf-scoring-icon.png", apple: "/apple-touch-icon.png" },
  manifest: "/manifest.webmanifest",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}<KeepFocusedControlVisible /></body></html>;
}
