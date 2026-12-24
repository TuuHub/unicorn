import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import "./globals.css";

// Instrument Sans (SIL OFL): a narrow-shouldered grotesque with calm, open forms. Self-hosted
// from @fontsource-variable, so the build fetches nothing. Only the upright variable face is
// preloaded (~30 KB) — Paper Mono loads on demand (~53 KB saved from first paint).
const sans = localFont({
  src: "../../node_modules/@fontsource-variable/instrument-sans/files/instrument-sans-latin-wght-normal.woff2",
  weight: "400 700",
  style: "normal",
  variable: "--font-sans",
  display: "swap",
});

const paperMono = localFont({
  src: "../fonts/PaperMono-Variable.woff2",
  weight: "100 800",
  variable: "--font-paper-mono",
  display: "swap",
  preload: false,
});

export const metadata: Metadata = {
  title: { default: "Unicorn", template: "%s — Unicorn" },
  robots: { index: false, follow: false },
  // Installed on a Home Screen the panel is an app of its own, which an iPhone needs before it lets
  // a site send notifications.
  manifest: "/manifest.webmanifest",
  openGraph: {
    title: "Unicorn",
    description: "Moodle, Ed and OnTrack in one place, for you and your agent.",
    images: [{ url: "https://unicorn.tuuhub.com/brand/unicorn/panel-card.jpg", width: 1800, height: 945 }],
  },
  twitter: { card: "summary_large_image" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#ffffff" },
    { media: "(prefers-color-scheme: dark)", color: "#0a0a0a" },
  ],
};

// Synchronously restore saved theme before first paint (eliminates light/dark flash on reload).
const THEME_BOOT =
  `try{var t=localStorage.getItem("unicorn:theme");if(t==="light"||t==="dark"){document.documentElement.setAttribute("data-theme",t);var m=document.querySelector('meta[name="theme-color"]');if(m)m.setAttribute("content",t==="dark"?"#0a0a0a":"#ffffff")}}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${paperMono.variable}`} suppressHydrationWarning>
      <head>
        <script data-cfasync="false" dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
