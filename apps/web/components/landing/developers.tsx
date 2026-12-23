import { DocsLink, SectionHeading, Status, type StatusKind } from "./ui";

const modules: { title: string; text: string; status: StatusKind }[] = [
  {
    title: "Validator modules",
    text: "One interface for every signature scheme an account can use.",
    status: "building",
  },
  {
    title: "TypeScript SDK",
    text: "Add scanning and migration to a wallet or dApp.",
    status: "building",
  },
  {
    title: "Migration API",
    text: "Read scan results, plans and reports from your own backend.",
    status: "planned",
  },
];

const K = ({ children }: { children: string }) => <span className="text-teal">{children}</span>;
const T = ({ children }: { children: string }) => <span className="text-muted">{children}</span>;

function CodePreview() {
  return (
    <figure className="preview">
      <figcaption className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-line px-5 py-3.5 text-sm">
        <span className="font-mono">IQGuardAccount.sol</span>
        <span className="text-muted">Draft interface, subject to change</span>
      </figcaption>
      <pre
        tabIndex={0}
        aria-label="Draft Solidity interface"
        className="overflow-x-auto p-5 font-mono text-[13px] leading-6 sm:p-6"
      >
        <code>
          <K>struct</K> SignedCall {"{"}
          {"\n    "}<T>address</T> target;
          {"\n    "}<T>uint256</T> value;
          {"\n    "}<T>bytes</T> data;
          {"\n    "}<T>uint256</T> nonce;
          {"\n    "}<T>uint256</T> keyEpoch;
          {"\n    "}<T>uint256</T> deadline;
          {"\n}\n\n"}
          <K>interface</K> IQGuardAccount {"{"}
          {"\n    "}<K>function</K> executeSigned(
          {"\n        "}SignedCall <T>calldata</T> call_,
          {"\n        "}<T>bytes calldata</T> signature
          {"\n    "}) <K>external returns</K> (<T>bytes memory</T>);
          {"\n\n    "}<K>function</K> keyEpoch()
          {"\n        "}<K>external view returns</K> (<T>uint256</T>);
          {"\n}"}
        </code>
      </pre>
    </figure>
  );
}

export function Developers() {
  return (
    <section id="developers" aria-labelledby="dev-title" className="section container-page">
      <div className="grid gap-10 lg:grid-cols-2 lg:items-center lg:gap-20">
        <div>
          <SectionHeading id="dev-title" title="Infrastructure developers can build on.">
            Bring account migration into a wallet, a dApp or an existing smart
            account.
          </SectionHeading>
          <ul className="reveal mt-8 divide-y divide-line border-y border-line">
            {modules.map(({ title, text, status }) => (
              <li key={title} className="py-5">
                <div className="title-row">
                  <h3 className="font-medium">{title}</h3>
                  <Status kind={status} />
                </div>
                <p className="mt-1 text-muted">{text}</p>
              </li>
            ))}
          </ul>
          <div className="mt-8">
            <DocsLink>Read Documentation</DocsLink>
          </div>
        </div>
        <div className="reveal min-w-0">
          <CodePreview />
        </div>
      </div>
    </section>
  );
}
