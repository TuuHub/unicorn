import type { Metadata } from "next";
import "./globals.css";

const FAVICON_SVG =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="8" fill="#17171b"/><path d="M9.5 11.5v5.8c0 3.7 2.8 6.2 6.5 6.2s6.5-2.5 6.5-6.2v-5.8h-3v5.7c0 2-1.4 3.4-3.5 3.4s-3.5-1.4-3.5-3.4v-5.7h-3Z" fill="#fafafc"/></svg>',
  );

export const metadata: Metadata = {
  title: "unicorn",
  robots: { index: false, follow: false },
  icons: { icon: FAVICON_SVG },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>{children}</body>
    </html>
  );
}
