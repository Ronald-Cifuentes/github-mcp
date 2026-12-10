import type { ReactNode } from "react";

export const metadata = {
  title: "GitHub MCP · servidor unificado",
  description: "Servidor MCP para controlar GitHub desde Claude.",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="es">
      <body
        style={{
          margin: 0,
          fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif',
          background: "#0d1117",
          color: "#e6edf3",
          lineHeight: 1.55,
        }}
      >
        {children}
      </body>
    </html>
  );
}
