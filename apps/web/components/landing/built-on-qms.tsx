import { site } from "@/lib/site";
import { FinalityReadout } from "./network-status";
import { SectionHeading, Status, type StatusKind } from "./ui";

const advantages: { title: string; text: string; status: StatusKind }[] = [
  {
    title: "EVM Compatibility",
    text: "Solidity contracts and existing Ethereum wallets work without changes.",
    status: "live",
  },
  {
    title: "Explicit Transaction Finality",
    text: "QMS marks blocks as final, so a migration is confirmed by the chain instead of a block count.",
    status: "live",
  },
  {
    title: "Post-Quantum Account Roadmap",
    text: "QMS plans post-quantum smart accounts. QGuard keeps the validator replaceable for that release.",
    status: "planned",
  },
];

function Layer({
  title,
  text,
  status,
  className = "",
  children,
}: {
  title: string;
  text: string;
  status: StatusKind;
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <li className={`layer ${className}`}>
      <div className="title-row">
        <h3 className="font-display text-lg font-medium">{title}</h3>
        <Status kind={status} />
      </div>
      <p className="mt-1 text-sm text-muted">{text}</p>
      {children}
    </li>
  );
}

export function BuiltOnQms() {
  return (
    <section aria-labelledby="qms-title" className="section container-page">
      <div className="grid gap-12 lg:grid-cols-2 lg:gap-20">
        <div>
          <SectionHeading id="qms-title" title="Built for the quantum era, on QMS." />
          <ul className="reveal mt-8 divide-y divide-line border-t border-line lg:mt-12">
            {advantages.map(({ title, text, status }) => (
              <li key={title} className="py-6">
                <div className="title-row">
                  <h3 className="heading-3">{title}</h3>
                  <Status kind={status} />
                </div>
                <p className="mt-2 max-w-[48ch] text-muted">{text}</p>
              </li>
            ))}
          </ul>
          <a
            href={site.qms.releases}
            target="_blank"
            rel="noreferrer"
            className="text-link mt-2 inline-block"
          >
            See what QMS has released
            <span className="sr-only">(opens in a new tab)</span>
          </a>
        </div>

        <div className="reveal self-center">
          <div className="layer-group">
            <p className="layer-owner">QGuard</p>
            <ul>
              <Layer
                title="QGuard Application"
                text="Scanner, migration planner and reports"
                status="building"
              />
              <Layer
                title="Modular Smart Account"
                text="Validator, recovery and freeze controls"
                status="building"
              />
            </ul>
          </div>
          <div className="layer-group mt-3">
            <p className="layer-owner">QMS</p>
            <ul>
              <Layer
                title="EVM Execution Layer"
                text="Runs the account contracts"
                status="live"
              />
              <Layer
                title="QMS Post-Quantum Finality"
                text="Blocks signed with ML-DSA-44 and Ed25519 together"
                status="live"
                className="layer-lit"
              >
                <FinalityReadout />
              </Layer>
            </ul>
          </div>
          <p className="mt-5 text-sm text-muted">
            Post-quantum finality protects blocks. It does not make user
            accounts quantum-resistant.
          </p>
        </div>
      </div>
    </section>
  );
}
