import type { Metadata } from "next";
import { htmlClassName } from "./fonts";
import "./globals.css";
import { GlobalErrorTrigger } from "@/components/verify/client-throws";

export const metadata: Metadata = {
  title: "Atelier Store",
  description: "Atelier Store",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={htmlClassName}>
      <body className="flex min-h-full flex-col">
        <GlobalErrorTrigger />
        {children}
      </body>
    </html>
  );
}
