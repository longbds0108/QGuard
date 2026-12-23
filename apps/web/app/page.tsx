import { BuiltOnQms } from "@/components/landing/built-on-qms";
import { Developers } from "@/components/landing/developers";
import { FinalCta } from "@/components/landing/final-cta";
import { Hero } from "@/components/landing/hero";
import { HowItWorks } from "@/components/landing/how-it-works";
import { Infrastructure } from "@/components/landing/infrastructure";
import { LaunchDialog } from "@/components/landing/launch-app";
import { Problem } from "@/components/landing/problem";
import { GlyphPaint } from "@/components/landing/q-glyph";
import { Showcase } from "@/components/landing/showcase";
import { SiteFooter } from "@/components/landing/site-footer";
import { SiteHeader } from "@/components/landing/site-header";

export default function LandingPage() {
  return (
    <div id="top" className="landing">
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <GlyphPaint />
      <SiteHeader />
      <main id="main">
        <Hero />
        <Problem />
        <Infrastructure />
        <HowItWorks />
        <Showcase />
        <BuiltOnQms />
        <Developers />
        <FinalCta />
      </main>
      <SiteFooter />
      <LaunchDialog />
    </div>
  );
}
