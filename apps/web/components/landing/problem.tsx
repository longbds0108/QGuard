import { Cartridge, OCTAGON, OpenRing, SealedRing } from "./q-glyph";
import { SectionHeading } from "./ui";

/* Three drawings share one 360x230 frame and the same track height, so they
   read as a single diagram when the columns sit side by side. */
const MID = 112;

/** One track behind all three columns. Tokens light up once they pass the check. */
function Track() {
  return (
    <svg
      viewBox="0 0 1080 230"
      className="absolute inset-x-0 top-0 hidden w-full md:block"
      aria-hidden
    >
      <path d={`M250 ${MID}H500`} stroke="var(--color-steel)" strokeWidth="1.5" />
      <path d={`M580 ${MID}H790`} stroke="var(--color-teal)" strokeWidth="1.5" opacity="0.6" />
      {[0, 1, 2, 3, 4].map((index) => (
        <circle
          key={index}
          cy={MID}
          r="5"
          className="track-token"
          style={{ animationDelay: `${index * -2}s, ${index * -2}s` }}
        />
      ))}
    </svg>
  );
}

const Backing = () => <path d={OCTAGON} fill="var(--color-ink)" />;

function LegacyDrawing() {
  return (
    <svg viewBox="0 0 360 230" className="w-full -translate-x-[26.4%] overflow-visible md:translate-x-0" aria-hidden>
      <g transform={`translate(180 ${MID}) scale(1.75)`}>
        <Backing />
        <SealedRing />
      </g>
      <text x="180" y={MID - 2} className="svg-label">ECDSA key</text>
      <text x="180" y={MID + 17} className="svg-note">is the address</text>
    </svg>
  );
}

function MigrationDrawing() {
  return (
    <svg viewBox="0 0 360 230" className="w-full -translate-x-[37.2%] overflow-visible md:translate-x-0" aria-hidden>
      <g transform={`translate(180 ${MID})`} fill="none" stroke="var(--color-teal)">
        <path d={OCTAGON} fill="var(--color-ink)" strokeWidth="1.5" transform="scale(0.95)" />
        <path d="m-15 1 11 11 21-24" strokeWidth="3" className="gate-light" />
      </g>
      <text x="134" y="190" className="svg-note [text-anchor:start] md:hidden">checked after finality</text>
      <text x="180" y="190" className="svg-note hidden md:block">checked after finality</text>
    </svg>
  );
}

function ReadyDrawing() {
  return (
    <svg viewBox="0 0 360 230" className="w-full -translate-x-[12.6%] overflow-visible md:translate-x-0" aria-hidden>
      <g transform={`translate(130 ${MID}) scale(1.75)`}>
        <Backing />
        <OpenRing />
        <Cartridge />
      </g>
      <text x="130" y={MID - 2} className="svg-label">Address</text>
      <text x="130" y={MID + 17} className="svg-note">stays the same</text>
      <text x="192" y={MID + 66} className="svg-on-teal">ECDSA</text>
      <g transform={`translate(233 ${MID}) scale(1.75)`}>
        <Cartridge dashed />
      </g>
      <text x="294" y="106" className="svg-label">Post-quantum</text>
      <text x="294" y="124" className="svg-note">planned</text>
    </svg>
  );
}

const stages = [
  {
    title: "Traditional Account",
    text: "The address is derived from one ECDSA key. Replacing that key means moving to a new address.",
    Drawing: LegacyDrawing,
  },
  {
    title: "QGuard Migration",
    text: "You sign each transfer yourself. QGuard plans the order and checks the result after finality.",
    Drawing: MigrationDrawing,
  },
  {
    title: "Quantum-Ready Account",
    text: "Authentication sits in a replaceable validator, so the signature scheme can change later.",
    Drawing: ReadyDrawing,
  },
];

export function Problem() {
  return (
    <section id="security" aria-labelledby="problem-title" className="section container-page">
      <div className="grid gap-x-12 lg:grid-cols-2 lg:items-end">
        <SectionHeading id="problem-title" title={
            <>
              <span className="block">Cryptography evolves.</span> Your accounts
              should too.
            </>
          } />
        <p className="lead reveal mt-5 max-w-[52ch] lg:mt-0">
          Signature schemes get replaced over time. Most blockchain accounts
          cannot follow, because the key that signs is also what defines the
          account.
        </p>
      </div>
      <div className="reveal mt-10 md:mt-14">
        <div className="relative">
        <Track />
        <ol className="relative grid gap-10 md:grid-cols-3 md:gap-0">
          {stages.map(({ title, text, Drawing }) => (
            <li key={title}>
              <Drawing />
              <div className="mt-4 md:pr-8">
                <h3 className="heading-3">{title}</h3>
                <p className="mt-2 max-w-[40ch] text-muted">{text}</p>
              </div>
            </li>
          ))}
        </ol>
        </div>
        <p className="mt-10 border-t border-line pt-5 text-sm text-muted">
          Quantum-ready describes the account architecture. The first QGuard
          accounts will validate with ECDSA, so they will not be
          quantum-resistant.
        </p>
      </div>
    </section>
  );
}
