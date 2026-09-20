import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Proctored Classroom",
  description: "LiveKit-powered proctored virtual classroom",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
