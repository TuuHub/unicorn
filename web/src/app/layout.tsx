import type { Metadata } from "next";
import localFont from "next/font/local";
import "react-clock/dist/Clock.css";
import "./globals.css";

// Instrument Sans (SIL OFL): a narrow-shouldered grotesque with calm, open forms. Self-hosted
// from @fontsource-variable, so the build fetches nothing.
const sans = localFont({
  src: [
    { path: "../../node_modules/@fontsource-variable/instrument-sans/files/instrument-sans-latin-wght-normal.woff2", style: "normal" },
    { path: "../../node_modules/@fontsource-variable/instrument-sans/files/instrument-sans-latin-wght-italic.woff2", style: "italic" },
  ],
  weight: "400 700",
  variable: "--font-sans",
  display: "swap",
});

const paperMono = localFont({
  src: "../fonts/PaperMono-Variable.woff2",
  weight: "100 800",
  variable: "--font-paper-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Unicorn",
  robots: { index: false, follow: false },
  openGraph: {
    title: "Unicorn",
    description: "Deadlines, what your agents remember, and every call they made.",
    images: [{ url: "https://unicorn.tuuhub.com/brand/unicorn/panel-card.jpg", width: 1800, height: 945 }],
  },
  twitter: { card: "summary_large_image" },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${paperMono.variable}`} suppressHydrationWarning>
      <body>{children}</body>
    </html>
  );
}
