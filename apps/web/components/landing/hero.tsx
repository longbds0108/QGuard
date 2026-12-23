import { HeroVisual } from "./hero-visual";
import { LaunchApp } from "./launch-app";
import { HeroNetwork } from "./network-status";
import { DocsLink } from "./ui";

export function Hero() {
  return (
    <section aria-labelledby="hero-title" className="hero-stage">
      <HeroVisual />
      <div className="hero container-page">
      <div className="hero-copy">
        <h1 id="hero-title" className="heading-1">
          Your Assets.
          <br />
          Ready for the <span className="text-lit">Quantum&nbsp;Era.</span>
        </h1>
        <p className="lead mt-6 max-w-[46ch] sm:mt-8">
          Prepare your blockchain accounts for the post-quantum transition with
          secure migration, modular authentication, and verifiable on-chain
          protection.
        </p>
        <div className="cta-row mt-8 sm:mt-10">
          <LaunchApp />
          <DocsLink>Explore Documentation</DocsLink>
        </div>
        <div className="mt-8 sm:mt-10">
          <HeroNetwork />
        </div>
      </div>
      </div>
    </section>
  );
}
