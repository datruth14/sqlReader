import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "SQLReader — Explore SQL Files Instantly",
  description: "Upload any .sql file, intelligently extract tabular data, view it in a table, and export as CSV.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>{children}</body>
    </html>
  );
}
