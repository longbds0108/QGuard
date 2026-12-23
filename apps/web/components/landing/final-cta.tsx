import Image from "next/image";
import still from "./cta-still.webp";
import { LaunchApp } from "./launch-app";
import { DocsLink } from "./ui";

export function FinalCta() {
  return (
    <section aria-labelledby="cta-title" className="cta-band">
      <div className="container-page cta-layout">
        <div className="reveal">
          <h2 id="cta-title" className="heading-2 max-w-[16ch] text-balance">
            <span className="block">Prepare today.</span> Migrate securely
            tomorrow.
          </h2>
          <div className="cta-row mt-8 sm:mt-10">
            <LaunchApp>Launch QGuard</LaunchApp>
            <DocsLink>Explore Documentation</DocsLink>
          </div>
        </div>
        <div className="cta-figure">
          <Image
            src={still}
            alt=""
            sizes="(min-width: 1024px) 520px, 340px"
            className="cta-mark"
          />
        </div>
      </div>
    </section>
  );
}
