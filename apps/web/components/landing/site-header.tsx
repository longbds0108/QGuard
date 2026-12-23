"use client";

import { useEffect, useRef, useState } from "react";
import { navItems, site } from "@/lib/site";
import { Close, External, LogoMark, Menu } from "./icons";
import { LaunchApp } from "./launch-app";
import { DocsLink } from "./ui";

export function SiteHeader() {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState("");
  const toggle = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const watcher = new IntersectionObserver(
      (entries) => {
        for (const { isIntersecting, target } of entries) {
          const href = `#${target.id}`;
          setCurrent((now) => (isIntersecting ? href : now === href ? "" : now));
        }
      },
      { rootMargin: "-45% 0px -54% 0px" },
    );
    navItems.forEach(({ href }) => {
      const section = document.querySelector(href);
      if (section) watcher.observe(section);
    });
    return () => watcher.disconnect();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      toggle.current?.focus();
    };
    const desktop = window.matchMedia("(min-width: 1024px)");
    const onDesktop = () => desktop.matches && setOpen(false);
    document.addEventListener("keydown", onKey);
    desktop.addEventListener("change", onDesktop);
    return () => {
      document.removeEventListener("keydown", onKey);
      desktop.removeEventListener("change", onDesktop);
    };
  }, [open]);

  const close = () => setOpen(false);

  return (
    <header className="site-header" data-open={open}>
      <div className="container-page flex h-16 items-center justify-between gap-3 sm:gap-6 lg:grid lg:h-[72px] lg:grid-cols-[1fr_auto_1fr]">
        <a href="#top" onClick={close} className="flex items-center gap-2.5 justify-self-start">
          <LogoMark className="size-7" />
          <span className="font-display text-xl font-semibold tracking-tight">QGuard</span>
        </a>

        <nav aria-label="Main" className="hidden items-center gap-1 lg:flex">
          {navItems.map((item) => (
            <a
              key={item.href}
              href={item.href}
              aria-current={current === item.href ? "location" : undefined}
              className="nav-link"
            >
              {item.label}
            </a>
          ))}
          <DocsLink className="nav-link" icon={false}>
            Docs
          </DocsLink>
        </nav>

        <div className="flex items-center gap-2 justify-self-end">
          {site.githubUrl && (
            <a href={site.githubUrl} target="_blank" rel="noreferrer" className="nav-link hidden lg:block">
              GitHub
            </a>
          )}
          <LaunchApp className="btn-sm" />
          <button
            ref={toggle}
            type="button"
            className="icon-btn -mr-2.5 lg:hidden"
            aria-expanded={open}
            aria-controls="mobile-menu"
            onClick={() => setOpen((value) => !value)}
          >
            {open ? <Close /> : <Menu />}
            <span className="sr-only">{open ? "Close menu" : "Open menu"}</span>
          </button>
        </div>
      </div>

      <nav id="mobile-menu" aria-label="Mobile" hidden={!open} className="mobile-menu lg:hidden">
        <ul className="container-page divide-y divide-line pb-6">
          {navItems.map((item) => (
            <li key={item.href}>
              <a href={item.href} onClick={close} className="block py-4 text-lg">
                {item.label}
              </a>
            </li>
          ))}
          <li>
            <a
              href={site.docsUrl}
              target="_blank"
              rel="noreferrer"
              className="flex items-center justify-between py-4 text-lg"
            >
              Docs <External className="size-5 text-muted" />
              <span className="sr-only">(QMS developer docs, opens in a new tab)</span>
            </a>
          </li>
          {site.githubUrl && (
            <li>
              <a href={site.githubUrl} target="_blank" rel="noreferrer" className="block py-4 text-lg">
                GitHub
              </a>
            </li>
          )}
        </ul>
      </nav>
    </header>
  );
}
