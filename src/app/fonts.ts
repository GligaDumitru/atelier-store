import { Cormorant_Garamond, Geist, Geist_Mono } from "next/font/google";

/**
 * The store's fonts, shared by the root layout and `global-error.tsx`, which
 * replaces the root layout and so must load them itself.
 */
const displaySerif = Cormorant_Garamond({
  variable: "--font-display-serif",
  subsets: ["latin"],
  weight: ["400", "500"],
  display: "swap",
});

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

/** Class names for `<html>`: the font variables plus the base text setup. */
export const htmlClassName = `${geistSans.variable} ${geistMono.variable} ${displaySerif.variable} h-full antialiased`;
