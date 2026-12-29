import { site } from "../lib/site.mjs";

export const metadata = { title: site.name, description: site.tagline };

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
