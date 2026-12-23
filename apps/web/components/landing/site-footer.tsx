import { site } from "@/lib/site";
import { LogoMark } from "./icons";
import { FooterNetwork } from "./network-status";
import { DocsLink } from "./ui";

const community = [
  { label: "Discord", href: site.qms.discord },
  { label: "Telegram", href: site.qms.telegram },
  { label: "X", href: site.qms.x },
];

export function SiteFooter() {
  return (
    <footer className="container-page py-12 sm:py-16">
      <div className="flex flex-col justify-between gap-10 sm:flex-row">
        <div>
          <a href="#top" className="inline-flex items-center gap-2.5">
            <LogoMark className="size-7" />
            <span className="font-display text-xl font-semibold tracking-tight">QGuard</span>
          </a>
          <p className="mt-3 text-sm text-muted">Quantum migration infrastructure</p>
        </div>
        <div className="grid grid-cols-2 gap-x-14 gap-y-8 sm:gap-x-20">
          <nav aria-label="QGuard">
            <h2 className="text-sm font-medium">QGuard</h2>
            <ul className="mt-2">
              <li><a href="#product" className="footer-link">Product</a></li>
              <li><DocsLink className="footer-link">Documentation</DocsLink></li>
              <li>
                <a href={site.githubUrl} target="_blank" rel="noreferrer" className="footer-link">
                  GitHub<span className="sr-only"> (opens in a new tab)</span>
                </a>
              </li>
            </ul>
          </nav>
          <nav aria-label="QMS community">
            <h2 className="text-sm font-medium">QMS community</h2>
            <ul className="mt-2">
              {community.map(({ label, href }) => (
                <li key={href}>
                  <a href={href} target="_blank" rel="noreferrer" className="footer-link">
                    {label}
                    <span className="sr-only">(QMS, opens in a new tab)</span>
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        </div>
      </div>
      <div className="mt-12 flex flex-col justify-between gap-4 border-t border-line pt-6 text-sm text-muted md:flex-row">
        <p>Testnet application. Native post-quantum account integration is planned.</p>
        <a
          href={site.qms.status}
          target="_blank"
          rel="noreferrer"
          className="transition-colors hover:text-text"
        >
          <FooterNetwork />
          <span className="sr-only">(network status page, opens in a new tab)</span>
        </a>
      </div>
    </footer>
  );
}
