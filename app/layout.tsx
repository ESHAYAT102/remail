import type { Metadata } from "next";
import { TrackInputModality } from "@/components/ui/input-modality";
import { DisableThemeTransitions } from "@/components/ui/theme-transitions";
import "./globals.css";

const applyThemeBeforePaint = `(function(){try{var match=document.cookie.match(/(?:^|; )remail_theme=([^;]*)/)||document.cookie.match(/(?:^|; )[a-z]+_theme=([^;]*)/);var theme=match?decodeURIComponent(match[1]):"system";if(theme==="light"||theme==="dark")document.documentElement.dataset.theme=theme;else delete document.documentElement.dataset.theme}catch(error){}})()`;

export const metadata: Metadata = {
  title: {
    default: "Remail",
    template: "%s · Remail",
  },
  description: "A design-first open-source mail provider.",
  icons: { icon: "/logo.png" },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: applyThemeBeforePaint }} />
        {/* Privacy-friendly analytics by Plausible */}
        <script
          async
          src="https://plausible.eshayat.com/js/pa-LI_LlBNWq8-9ksfJsmay-.js"
        ></script>
        <script
          dangerouslySetInnerHTML={{
            __html: `window.plausible=window.plausible||function(){(plausible.q=plausible.q||[]).push(arguments)},plausible.init=plausible.init||function(i){plausible.o=i||{}};plausible.init()`,
          }}
        />
      </head>
      <body>
        <DisableThemeTransitions />
        <TrackInputModality />
        <a className="skip-link" href="#main" suppressHydrationWarning>
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
}
