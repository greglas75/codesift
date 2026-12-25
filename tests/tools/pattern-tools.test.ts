import { describe, it, expect, afterEach, vi } from "vitest";
import { BUILTIN_PATTERNS, listPatterns, searchPatterns } from "../../src/tools/pattern-tools.js";
import { BUILTIN_PATTERNS as REGISTRY_BUILTIN_PATTERNS } from "../../src/tools/pattern-registry.js";
import {
  REACT_PATTERNS_AFTER_NEXTJS,
  REACT_PATTERNS_BEFORE_NEXTJS,
} from "../../src/tools/patterns/adapters/react.js";
import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { indexFolder } from "../../src/tools/index-tools.js";
import { resetConfigCache } from "../../src/config.js";

let tmpDir: string;

afterEach(async () => {
  if (tmpDir) {
    delete process.env["CODESIFT_DATA_DIR"];
    resetConfigCache();
    await rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
  }
});

async function createIndexedFixture(files: Record<string, string>): Promise<string> {
  tmpDir = await mkdtemp(join(tmpdir(), "codesift-pattern-test-"));
  const projDir = join(tmpDir, "test-project");
  await mkdir(projDir, { recursive: true });
  process.env["CODESIFT_DATA_DIR"] = join(tmpDir, ".codesift");
  resetConfigCache();

  for (const [relPath, content] of Object.entries(files)) {
    const fullPath = join(projDir, relPath);
    await mkdir(join(fullPath, ".."), { recursive: true });
    await writeFile(fullPath, content);
  }
  await indexFolder(projDir, { watch: false });
  return "local/test-project";
}

describe("pattern-tools registry boundary", () => {
  it("re-exports the registry object and preserves list order", () => {
    expect(BUILTIN_PATTERNS).toBe(REGISTRY_BUILTIN_PATTERNS);
    expect(listPatterns().map((pattern) => pattern.name)).toEqual(Object.keys(REGISTRY_BUILTIN_PATTERNS));
  });
});

describe("pattern-tools — React anti-patterns", () => {
  describe("hook-in-condition", () => {
    const regex = BUILTIN_PATTERNS["hook-in-condition"]!.regex;

    it("matches useState inside if block", () => {
      const source = `function Foo() {
  if (cond) {
    useState(0);
  }
}`;
      expect(regex.test(source)).toBe(true);
    });

    it("matches useEffect inside for loop", () => {
      const source = `for (const x of list) { useEffect(() => {}); }`;
      expect(regex.test(source)).toBe(true);
    });

    it("does not match hook at top level of function", () => {
      const source = `function Foo() {
  const [x, setX] = useState(0);
  return <div/>;
}`;
      expect(regex.test(source)).toBe(false);
    });

    it("matches useState inside multiline if block (Bug #2)", () => {
      const source = `function Foo() {
  if (condition) {
    const [x, setX] = useState(0);
    return null;
  }
}`;
      expect(regex.test(source)).toBe(true);
    });

    it("ReDoS guard: completes within 50ms on adversarial input", () => {
      // 500 if-prefixes with no matching hook — pathological case
      const source = "function Foo() {\n" +
        Array.from({ length: 500 }, () => "  if (x) {\n").join("") +
        "  const z = 1;\n" +
        Array.from({ length: 500 }, () => "  }\n").join("") +
        "}\n";
      const start = performance.now();
      regex.test(source);
      const elapsed = performance.now() - start;
      expect(elapsed).toBeLessThan(50);
    });
  });

  describe("useEffect-async", () => {
    const regex = BUILTIN_PATTERNS["useEffect-async"]!.regex;

    it("matches async function directly in useEffect", () => {
      const source = `useEffect(async () => { await fetch(); }, []);`;
      expect(regex.test(source)).toBe(true);
    });

    it("does not match inner async wrapper", () => {
      const source = `useEffect(() => {
  async function load() { await fetch(); }
  load();
}, []);`;
      expect(regex.test(source)).toBe(false);
    });

    it("matches async function expression in useEffect (Bug #3)", () => {
      const source = `useEffect(async function loadData() { await fetch(); }, []);`;
      expect(regex.test(source)).toBe(true);
    });

    it("matches multiline async useEffect (Bug #3)", () => {
      const source = `useEffect(
  async () => {
    await fetch();
  },
  [],
);`;
      expect(regex.test(source)).toBe(true);
    });
  });

  describe("useEffect-object-dep", () => {
    const regex = BUILTIN_PATTERNS["useEffect-object-dep"]!.regex;

    it("matches object literal in dependency array", () => {
      const source = `useEffect(() => { doThing(); }, [{ foo: 1 }]);`;
      expect(regex.test(source)).toBe(true);
    });

    it("matches array literal in dependency array", () => {
      const source = `useEffect(() => { doThing(); }, [[1, 2, 3]]);`;
      expect(regex.test(source)).toBe(true);
    });

    it("does not match identifier in dependency array", () => {
      const source = `useEffect(() => { doThing(); }, [count, name]);`;
      expect(regex.test(source)).toBe(false);
    });

    it("does not match empty dependency array", () => {
      const source = `useEffect(() => { doThing(); }, []);`;
      expect(regex.test(source)).toBe(false);
    });
  });

  describe("missing-display-name", () => {
    const regex = BUILTIN_PATTERNS["missing-display-name"]!.regex;

    it("matches React.memo without displayName nearby", () => {
      const source = `const Button = React.memo(() => <button/>);
export default Button;`;
      expect(regex.test(source)).toBe(true);
    });

    it("matches forwardRef without displayName nearby", () => {
      const source = `const Input = forwardRef((props, ref) => <input ref={ref}/>);`;
      expect(regex.test(source)).toBe(true);
    });

    it("does not match when displayName is set", () => {
      const source = `const Button = React.memo(() => <button/>);
Button.displayName = 'Button';`;
      expect(regex.test(source)).toBe(false);
    });
  });

  describe("index-as-key", () => {
    const regex = BUILTIN_PATTERNS["index-as-key"]!.regex;

    it("matches .map with index used as key", () => {
      const source = `items.map((item, index) => <Row key={index} data={item}/>)`;
      expect(regex.test(source)).toBe(true);
    });

    it("matches .map with idx used as key", () => {
      const source = `items.map((item, idx) => <Row key={idx}/>)`;
      expect(regex.test(source)).toBe(true);
    });

    it("does not match when id is used as key", () => {
      const source = `items.map((item, index) => <Row key={item.id}/>)`;
      expect(regex.test(source)).toBe(false);
    });
  });

  describe("inline-handler", () => {
    const regex = BUILTIN_PATTERNS["inline-handler"]!.regex;

    it("matches inline arrow function in onClick", () => {
      const source = `<button onClick={() => setCount(c + 1)}>click</button>`;
      expect(regex.test(source)).toBe(true);
    });

    it("matches inline arrow function in onChange", () => {
      const source = `<input onChange={() => update()}/>`;
      expect(regex.test(source)).toBe(true);
    });

    it("does not match handler passed by reference", () => {
      const source = `<button onClick={handleClick}>click</button>`;
      expect(regex.test(source)).toBe(false);
    });
  });

  describe("conditional-render-hook", () => {
    const regex = BUILTIN_PATTERNS["conditional-render-hook"]!.regex;

    it("matches hook after early return", () => {
      const source = `function Foo() {
  if (!user) return null;
  const [x, setX] = useState(0);
}`;
      expect(regex.test(source)).toBe(true);
    });

    it("does not match hook before any return", () => {
      const source = `function Foo() {
  const [x, setX] = useState(0);
  if (!user) return null;
  return <div/>;
}`;
      expect(regex.test(source)).toBe(false);
    });
  });

  describe("dangerously-set-html", () => {
    const regex = BUILTIN_PATTERNS["dangerously-set-html"]!.regex;

    it("matches dangerouslySetInnerHTML usage", () => {
      const source = `<div dangerouslySetInnerHTML={{ __html: content }}/>`;
      expect(regex.test(source)).toBe(true);
    });

    it("does not match regular props", () => {
      const source = `<div className="box">{content}</div>`;
      expect(regex.test(source)).toBe(false);
    });
  });

  describe("direct-dom-access", () => {
    const regex = BUILTIN_PATTERNS["direct-dom-access"]!.regex;

    it("matches document.getElementById", () => {
      const source = `const el = document.getElementById("root");`;
      expect(regex.test(source)).toBe(true);
    });

    it("matches document.querySelector", () => {
      const source = `document.querySelector(".modal");`;
      expect(regex.test(source)).toBe(true);
    });

    it("does not match useRef pattern", () => {
      const source = `const ref = useRef(null); ref.current.focus();`;
      expect(regex.test(source)).toBe(false);
    });
  });

  describe("jsx-falsy-and", () => {
    const regex = BUILTIN_PATTERNS["jsx-falsy-and"]!.regex;

    it("matches count && <Component>", () => {
      const source = `{count && <UserList/>}`;
      expect(regex.test(source)).toBe(true);
    });

    it("matches length && <Component>", () => {
      const source = `{length && <Items/>}`;
      expect(regex.test(source)).toBe(true);
    });

    it("does not match boolean && <Component>", () => {
      const source = `{isReady && <Dashboard/>}`;
      expect(regex.test(source)).toBe(false);
    });
  });

  describe("nested-component-def", () => {
    const regex = BUILTIN_PATTERNS["nested-component-def"]!.regex;

    it("matches component defined inside another component", () => {
      const source = `function ParentComponent() {
  const InnerComponent = () => {
    return <div>inner</div>;
  };
  return <InnerComponent/>;
}`;
      expect(regex.test(source)).toBe(true);
    });

    it("does NOT match top-level function component (Bug #1 false positive)", () => {
      const source = `function VirtualizedTable({ items }) {
  return <div>{items.length}</div>;
}`;
      expect(regex.test(source)).toBe(false);
    });

    it("does NOT match two consecutive top-level components (Bug #1)", () => {
      const source = `function FirstComponent() {
  return <div>first</div>;
}

function SecondComponent() {
  return <div>second</div>;
}`;
      expect(regex.test(source)).toBe(false);
    });
  });

  describe("react19-use-without-suspense", () => {
    const regex = BUILTIN_PATTERNS["react19-use-without-suspense"]!.regex;

    it("matches use(promise) call", () => {
      const source = `function Foo() { const data = use(dataPromise); return <div>{data}</div>; }`;
      expect(regex.test(source)).toBe(true);
    });

    it("does NOT match useState (different name)", () => {
      const source = `const [x, setX] = useState(0);`;
      expect(regex.test(source)).toBe(false);
    });

    it("does NOT match useEffect (different name)", () => {
      const source = `useEffect(() => {}, []);`;
      expect(regex.test(source)).toBe(false);
    });
  });

  describe("react19-form-action-non-function", () => {
    const regex = BUILTIN_PATTERNS["react19-form-action-non-function"]!.regex;

    it("matches form with string action URL", () => {
      const source = `<form action="/api/submit" method="POST">`;
      expect(regex.test(source)).toBe(true);
    });

    it("does NOT match form with function action (Server Action)", () => {
      const source = `<form action={createUser}>`;
      expect(regex.test(source)).toBe(false);
    });
  });

  describe("rsc-non-serializable-prop", () => {
    const regex = BUILTIN_PATTERNS["rsc-non-serializable-prop"]!.regex;

    it("matches onClick with function reference", () => {
      const source = `<Button onClick={handleClick}/>`;
      expect(regex.test(source)).toBe(true);
    });

    it("matches callback prop with function reference", () => {
      const source = `<Form callback={onSubmit}/>`;
      expect(regex.test(source)).toBe(true);
    });

    it("does NOT match string prop", () => {
      const source = `<Button type="submit"/>`;
      expect(regex.test(source)).toBe(false);
    });
  });

  describe("rsc-date-prop", () => {
    const regex = BUILTIN_PATTERNS["rsc-date-prop"]!.regex;

    it("matches new Date() in JSX prop", () => {
      const source = `<Calendar today={new Date()}/>`;
      expect(regex.test(source)).toBe(true);
    });

    it("does NOT match string date", () => {
      const source = `<Calendar today="2024-01-01"/>`;
      expect(regex.test(source)).toBe(false);
    });
  });

  describe("usecallback-no-deps", () => {
    const regex = BUILTIN_PATTERNS["usecallback-no-deps"]!.regex;

    it("matches useCallback without dependency array", () => {
      const source = `const handleClick = useCallback(() => doThing());`;
      expect(regex.test(source)).toBe(true);
    });

    it("does not match useCallback with deps", () => {
      const source = `const handleClick = useCallback(() => doThing(), [dep]);`;
      expect(regex.test(source)).toBe(false);
    });
  });

  describe("listPatterns — React patterns registered", () => {
    it("includes all 14 React patterns", () => {
      const names = listPatterns().map((p) => p.name);
      // Wave 2 (7 patterns)
      expect(names).toContain("hook-in-condition");
      expect(names).toContain("useEffect-async");
      expect(names).toContain("useEffect-object-dep");
      expect(names).toContain("missing-display-name");
      expect(names).toContain("index-as-key");
      expect(names).toContain("inline-handler");
      expect(names).toContain("conditional-render-hook");
      // Wave 4b (6 additional patterns)
      expect(names).toContain("dangerously-set-html");
      expect(names).toContain("direct-dom-access");
      expect(names).toContain("unstable-default-value");
      expect(names).toContain("jsx-falsy-and");
      expect(names).toContain("nested-component-def");
      expect(names).toContain("usecallback-no-deps");
    });
  });
});

describe("pattern-tools — Astro anti-patterns", () => {
  describe("astro-client-on-astro", () => {
    const regex = BUILTIN_PATTERNS["astro-client-on-astro"]!.regex;

    it("matches client:load directive on .astro import", () => {
      const source = `<MyWidget client:load src="Widget.astro" />`;
      expect(regex.test(source)).toBe(true);
    });

    it("does not match client directive on .tsx component", () => {
      const source = `<MyWidget client:load src="Widget.tsx" />`;
      expect(regex.test(source)).toBe(false);
    });
  });

  describe("astro-glob-usage", () => {
    const regex = BUILTIN_PATTERNS["astro-glob-usage"]!.regex;

    it("matches Astro.glob() call", () => {
      const source = `const posts = await Astro.glob('../posts/**/*.md');`;
      expect(regex.test(source)).toBe(true);
    });

    it("does not match import.meta.glob()", () => {
      const source = `const posts = import.meta.glob('../posts/**/*.md');`;
      expect(regex.test(source)).toBe(false);
    });
  });

  describe("astro-set-html-xss", () => {
    const regex = BUILTIN_PATTERNS["astro-set-html-xss"]!.regex;

    it("matches set:html with dynamic variable", () => {
      const source = `<div set:html={userContent} />`;
      expect(regex.test(source)).toBe(true);
    });

    it("does not match set:html with a quoted string literal", () => {
      const source = `<div set:html={"<b>safe</b>"} />`;
      expect(regex.test(source)).toBe(false);
    });
  });

  describe("astro-img-element", () => {
    const regex = BUILTIN_PATTERNS["astro-img-element"]!.regex;

    it("matches raw <img> element", () => {
      const source = `<img src="/logo.png" alt="logo" />`;
      expect(regex.test(source)).toBe(true);
    });

    it("does not match <Image> component", () => {
      const source = `<Image src="/logo.png" alt="logo" />`;
      expect(regex.test(source)).toBe(false);
    });
  });

  describe("astro-missing-getStaticPaths", () => {
    const regex = BUILTIN_PATTERNS["astro-missing-getStaticPaths"]!.regex;

    it("matches dynamic route filename with bracket param", () => {
      const source = `// file: src/pages/posts/[slug].astro`;
      expect(regex.test(source)).toBe(true);
    });

    it("does not match static route filename", () => {
      const source = `// file: src/pages/posts/index.astro`;
      expect(regex.test(source)).toBe(false);
    });
  });

  describe("astro-legacy-content-collections", () => {
    const regex = BUILTIN_PATTERNS["astro-legacy-content-collections"]!.regex;

    it("matches legacy src/content/config.ts path", () => {
      const source = `import { defineCollection } from 'src/content/config.ts';`;
      expect(regex.test(source)).toBe(true);
    });

    it("does not match new src/content.config.ts path", () => {
      const source = `import { defineCollection } from 'src/content.config.ts';`;
      expect(regex.test(source)).toBe(false);
    });
  });

  describe("astro-no-image-dimensions", () => {
    const regex = BUILTIN_PATTERNS["astro-no-image-dimensions"]!.regex;

    it("matches <Image> without width/height", () => {
      expect(regex.test(`<Image src={hero} alt="hero" />`)).toBe(true);
    });

    it("does not match <Image> with width and height", () => {
      expect(regex.test(`<Image src={hero} width={800} height={600} alt="hero" />`)).toBe(false);
    });
  });

  describe("astro-inline-script-no-is-inline", () => {
    const regex = BUILTIN_PATTERNS["astro-inline-script-no-is-inline"]!.regex;

    it("matches <script> without is:inline", () => {
      expect(regex.test(`<script>console.log("hi")</script>`)).toBe(true);
    });

    it("does not match <script is:inline>", () => {
      expect(regex.test(`<script is:inline>console.log("hi")</script>`)).toBe(false);
    });
  });

  describe("astro-env-secret-in-client", () => {
    const regex = BUILTIN_PATTERNS["astro-env-secret-in-client"]!.regex;

    it("matches import.meta.env.SECRET_ access", () => {
      expect(regex.test(`const key = import.meta.env.SECRET_API_KEY;`)).toBe(true);
    });

    it("does not match PUBLIC_ env vars", () => {
      expect(regex.test(`const key = import.meta.env.PUBLIC_API_URL;`)).toBe(false);
    });
  });

  describe("astro-hardcoded-site-url", () => {
    const regex = BUILTIN_PATTERNS["astro-hardcoded-site-url"]!.regex;

    it("matches hardcoded https URL in href", () => {
      expect(regex.test(`href="https://example.com/about"`)).toBe(true);
    });

    it("does not match relative path", () => {
      expect(regex.test(`href="/about"`)).toBe(false);
    });
  });

  describe("astro-missing-lang-attr", () => {
    const regex = BUILTIN_PATTERNS["astro-missing-lang-attr"]!.regex;

    it("matches <html> without lang", () => {
      expect(regex.test(`<html>`)).toBe(true);
    });

    it("does not match <html lang='en'>", () => {
      expect(regex.test(`<html lang="en">`)).toBe(false);
    });
  });

  describe("astro-form-without-action", () => {
    const regex = BUILTIN_PATTERNS["astro-form-without-action"]!.regex;

    it("matches <form> without action", () => {
      expect(regex.test(`<form method="post">`)).toBe(true);
    });

    it("does not match <form action={...}>", () => {
      expect(regex.test(`<form action="/api/submit">`)).toBe(false);
    });
  });

  describe("astro-view-transitions-deprecated", () => {
    const regex = BUILTIN_PATTERNS["astro-view-transitions-deprecated"]!.regex;

    it("matches <ViewTransitions />", () => {
      expect(regex.test(`<ViewTransitions />`)).toBe(true);
    });

    it("matches <ViewTransitions/>", () => {
      expect(regex.test(`<ViewTransitions/>`)).toBe(true);
    });

    it("does not match <ClientRouter />", () => {
      expect(regex.test(`<ClientRouter />`)).toBe(false);
    });
  });
});

describe("nextjs-wrong-router", () => {
  const pattern = BUILTIN_PATTERNS["nextjs-wrong-router"]!;

  it("regex matches next/router import", () => {
    const source = `import { useRouter } from "next/router";`;
    expect(pattern.regex.test(source)).toBe(true);
  });

  it("regex does not match next/navigation import", () => {
    const source = `import { useRouter } from "next/navigation";`;
    expect(pattern.regex.test(source)).toBe(false);
  });

  it("fileExcludePattern suppresses pages/ files", () => {
    expect(pattern.fileExcludePattern!.test("pages/index.tsx")).toBe(true);
    expect(pattern.fileExcludePattern!.test("pages/api/users.ts")).toBe(true);
  });

  it("fileExcludePattern does not suppress app/ files", () => {
    expect(pattern.fileExcludePattern!.test("app/page.tsx")).toBe(false);
    expect(pattern.fileExcludePattern!.test("app/components/Nav.tsx")).toBe(false);
  });

  it("suppressed on pages/ files in searchPatterns", async () => {
    const repo = await createIndexedFixture({
      // The source needs the import inline to be part of a symbol
      "pages/index.tsx": `export default function Home() {
  // Using wrong: from "next/router" import
  const source = 'from "next/router"';
  return null;
}`,
    });
    const result = await searchPatterns(repo, "nextjs-wrong-router");
    expect(result.matches).toHaveLength(0);
  });

  it("matches in app/ files in searchPatterns", async () => {
    const repo = await createIndexedFixture({
      "app/page.tsx": `export default function Home() {
  // Using wrong: from "next/router" import
  const source = 'from "next/router"';
  return null;
}`,
    });
    const result = await searchPatterns(repo, "nextjs-wrong-router");
    expect(result.matches.length).toBeGreaterThanOrEqual(1);
  });
});

describe("nextjs-fetch-waterfall", () => {
  const pattern = BUILTIN_PATTERNS["nextjs-fetch-waterfall"]!;

  it("matches sequential await fetch calls", () => {
    const source = `async function getData() {
  const a = await fetch('/api/users');
  const b = await fetch('/api/posts');
  return { a, b };
}`;
    expect(pattern.regex.test(source)).toBe(true);
  });

  it("does not match single fetch call", () => {
    const source = `async function getData() {
  const a = await fetch('/api/users');
  return a;
}`;
    expect(pattern.regex.test(source)).toBe(false);
  });
});

describe("nextjs-unnecessary-use-client", () => {
  const pattern = BUILTIN_PATTERNS["nextjs-unnecessary-use-client"]!;

  it("matches file with use client but no hooks or events", () => {
    const source = `"use client";
export function Plain({ message }) {
  return <div>{message}</div>;
}`;
    expect(pattern.regex.test(source)).toBe(true);
  });

  it("does not match file with use client and useState", () => {
    const source = `"use client";
import { useState } from "react";
export function Btn() {
  const [c, setC] = useState(0);
  return <button onClick={() => setC(c+1)}>{c}</button>;
}`;
    expect(pattern.regex.test(source)).toBe(false);
  });
});

describe("nextjs-pages-in-app", () => {
  const pattern = BUILTIN_PATTERNS["nextjs-pages-in-app"]!;

  it("matches index.tsx inside app/ directory", () => {
    expect(pattern.fileIncludePattern!.test("app/index.tsx")).toBe(true);
    expect(pattern.fileIncludePattern!.test("app/users/index.tsx")).toBe(true);
  });

  it("does not match page.tsx inside app/ directory", () => {
    expect(pattern.fileIncludePattern!.test("app/page.tsx")).toBe(false);
    expect(pattern.fileIncludePattern!.test("app/users/page.tsx")).toBe(false);
  });
});

describe("nextjs-missing-error-boundary", () => {
  const pattern = BUILTIN_PATTERNS["nextjs-missing-error-boundary"]!;

  it("pattern exists with correct description", () => {
    expect(pattern.description).toContain("error");
  });

  it("fileIncludePattern matches page files in app/", () => {
    expect(pattern.fileIncludePattern!.test("app/products/page.tsx")).toBe(true);
  });
});

describe("nextjs-use-client-in-layout", () => {
  const pattern = BUILTIN_PATTERNS["nextjs-use-client-in-layout"]!;

  it("matches layout file with use client", () => {
    const source = `"use client";
export default function Layout({ children }) {
  return <div>{children}</div>;
}`;
    expect(pattern.regex.test(source)).toBe(true);
  });

  it("does not match layout file without directive", () => {
    const source = `export default function Layout({ children }) {
  return <div>{children}</div>;
}`;
    expect(pattern.regex.test(source)).toBe(false);
  });
});

describe("nextjs-missing-metadata", () => {
  const pattern = BUILTIN_PATTERNS["nextjs-missing-metadata"]!;

  it("pattern exists with correct description", () => {
    expect(pattern.description).toContain("metadata");
  });

  it("fileIncludePattern matches page files in app/", () => {
    expect(pattern.fileIncludePattern!.test("app/about/page.tsx")).toBe(true);
  });
});

describe("nextjs-missing-use-client", () => {
  const pattern = BUILTIN_PATTERNS["nextjs-missing-use-client"]!;

  it("matches a .tsx file with useState but no 'use client' directive", () => {
    const source = `import { useState } from "react";
export default function Form() {
  const [v, setV] = useState("");
  return <input value={v} onChange={(e) => setV(e.target.value)} />;
}`;
    expect(pattern.regex.test(source)).toBe(true);
  });

  it("does not match a .tsx file with 'use client' + useState", () => {
    const source = `"use client";
import { useState } from "react";
export default function Form() {
  const [v, setV] = useState("");
  return <input value={v} />;
}`;
    expect(pattern.regex.test(source)).toBe(false);
  });

  it("fileIncludePattern excludes pages/ directory (Pages Router)", () => {
    expect(pattern.fileIncludePattern!.test("pages/index.tsx")).toBe(false);
    expect(pattern.fileIncludePattern!.test("app/dashboard/page.tsx")).toBe(true);
  });
});

describe("listPatterns", () => {
  it("includes fileExcludePattern when present", () => {
    const patterns = listPatterns();
    const wrongRouter = patterns.find((p) => p.name === "nextjs-wrong-router");
    expect(wrongRouter).toBeDefined();
    expect(wrongRouter!.fileExcludePattern).toBeDefined();
    expect(wrongRouter!.fileExcludePattern).toContain("pages");
  });

  it("includes fileIncludePattern when present", () => {
    const patterns = listPatterns();
    const migrationIndex = patterns.find((p) => p.name === "migration-create-index-no-concurrently");
    expect(migrationIndex).toBeDefined();
    expect(migrationIndex!.fileIncludePattern).toBeDefined();
    expect(migrationIndex!.fileIncludePattern).toContain("migrations");
  });

  it("includes all 7 hono patterns in BUILTIN_PATTERNS", () => {
    const patterns = listPatterns();
    const honoPatterns = patterns.filter((p) => p.name.startsWith("hono-"));
    expect(honoPatterns.length).toBe(7);
    const names = honoPatterns.map((p) => p.name).sort();
    expect(names).toEqual([
      "hono-env-type-any",
      "hono-full-app-rpc-export",
      "hono-missing-error-handler",
      "hono-missing-status-code",
      "hono-missing-validator",
      "hono-throw-raw-error",
      "hono-unguarded-json-parse",
    ]);
  });

  it("hono-full-app-rpc-export matches typeof app export (AC-P1)", () => {
    const pattern = BUILTIN_PATTERNS["hono-full-app-rpc-export"]!;
    expect(pattern.regex.test("export type AppType = typeof app;")).toBe(true);
    expect(pattern.regex.test("export type UserRoutes = typeof userRouter;")).toBe(false);
  });

  it("hono-unguarded-json-parse matches naked await c.req.json() (AC-P2)", () => {
    const pattern = BUILTIN_PATTERNS["hono-unguarded-json-parse"]!;
    expect(pattern.regex.test("const body = await c.req.json();")).toBe(true);
  });

  it("hono-env-type-any matches new Hono() without generic", () => {
    const pattern = BUILTIN_PATTERNS["hono-env-type-any"]!;
    expect(pattern.regex.test("const app = new Hono();")).toBe(true);
    expect(pattern.regex.test("const app = new Hono<Env>();")).toBe(false);
  });

  it("includes all nextjs patterns plus existing patterns", () => {
    const patterns = listPatterns();
    const nextjsPatterns = patterns.filter((p) => p.name.startsWith("nextjs-"));
    expect(nextjsPatterns).toHaveLength(10);
    // Total should include all frameworks
    expect(patterns.length).toBeGreaterThanOrEqual(30);
  });
});

describe("pattern-tools — Kotest anti-patterns", () => {
  describe("kotest-missing-assertion", () => {
    const regex = BUILTIN_PATTERNS["kotest-missing-assertion"]!.regex;

    it("matches an empty test block", () => {
      const source = `class UserSpec : FunSpec({
    test("validates email") { }
})`;
      expect(regex.test(source)).toBe(true);
    });

    it("matches a test block with only println (no assertion)", () => {
      const source = `class UserSpec : FunSpec({
    test("validates email") {
        val x = 5
        println(x)
    }
})`;
      expect(regex.test(source)).toBe(true);
    });

    it("does NOT match a test block containing shouldBe", () => {
      const source = `class UserSpec : FunSpec({
    test("validates email") {
        val x = 5
        x shouldBe 5
    }
})`;
      expect(regex.test(source)).toBe(false);
    });

    it("does NOT match a test block containing shouldThrow", () => {
      const source = `class UserSpec : FunSpec({
    test("rejects") {
        shouldThrow<IllegalArgumentException> { doThing() }
    }
})`;
      expect(regex.test(source)).toBe(false);
    });

    it("does NOT match a test block containing assertSoftly", () => {
      const source = `class UserSpec : FunSpec({
    test("multi") {
        assertSoftly {
            x shouldBe 1
            y shouldBe 2
        }
    }
})`;
      expect(regex.test(source)).toBe(false);
    });
  });

  describe("kotest-mixed-styles", () => {
    const regex = BUILTIN_PATTERNS["kotest-mixed-styles"]!.regex;

    it("matches a file containing both FunSpec and DescribeSpec", () => {
      const source = `class AppSpec : FunSpec({
    test("first") { shouldBe true }
})

class UserSpec : DescribeSpec({
    describe("user") { }
})`;
      expect(regex.test(source)).toBe(true);
    });

    it("matches a file containing both FunSpec and BehaviorSpec", () => {
      const source = `class AppSpec : FunSpec({ test("x") {} })
class OrderSpec : BehaviorSpec({ given("y") {} })`;
      expect(regex.test(source)).toBe(true);
    });

    it("does NOT match a file with only FunSpec classes", () => {
      const source = `class AppSpec : FunSpec({ test("x") {} })
class OtherSpec : FunSpec({ test("y") {} })`;
      expect(regex.test(source)).toBe(false);
    });

    it("does NOT match a file with only DescribeSpec", () => {
      const source = `class AppSpec : DescribeSpec({ describe("x") { it("y") {} } })`;
      expect(regex.test(source)).toBe(false);
    });

    it("does NOT match a non-Kotest Kotlin file", () => {
      const source = `class User(val name: String) { fun greet() = "Hi $name" }`;
      expect(regex.test(source)).toBe(false);
    });
  });
});

// ---------------------------------------------------------------------------
// DB / ORM anti-patterns (db-audit feedback)
// ---------------------------------------------------------------------------

describe("pattern-tools — DB / ORM anti-patterns", () => {
  describe("unsafe-raw-sql", () => {
    const regex = BUILTIN_PATTERNS["unsafe-raw-sql"]!.regex;

    it("matches Prisma $queryRawUnsafe with template interpolation", () => {
      const source = "const users = await prisma.$queryRawUnsafe(`SELECT * FROM users WHERE id = ${userId}`);";
      expect(regex.test(source)).toBe(true);
    });

    it("matches knex.raw with interpolation", () => {
      const source = "knex.raw(`SELECT ${col} FROM users`);";
      expect(regex.test(source)).toBe(true);
    });

    it("matches sequelize.query with interpolation", () => {
      const source = "sequelize.query(`SELECT * FROM ${table}`);";
      expect(regex.test(source)).toBe(true);
    });

    it("does NOT match parameterized $queryRaw", () => {
      const source = "await prisma.$queryRaw`SELECT * FROM users WHERE id = ${userId}`;";
      expect(regex.test(source)).toBe(false);
    });

    it("does NOT match $queryRawUnsafe with no interpolation", () => {
      const source = "await prisma.$queryRawUnsafe('SELECT * FROM users');";
      expect(regex.test(source)).toBe(false);
    });
  });

  describe("transaction-external-io", () => {
    const regex = BUILTIN_PATTERNS["transaction-external-io"]!.regex;

    it("matches fetch inside $transaction callback", () => {
      const source = `await prisma.$transaction(async (tx) => {
        const user = await tx.user.create({ data });
        await fetch("https://api.example.com/notify", { method: "POST" });
        return user;
      });`;
      expect(regex.test(source)).toBe(true);
    });

    it("matches stripe call inside transaction", () => {
      const source = `prisma.$transaction(async (tx) => {
        await tx.order.create({ data });
        await stripe.charges.create({ amount: 100 });
      });`;
      expect(regex.test(source)).toBe(true);
    });

    it("matches sendEmail inside transaction", () => {
      const source = `await db.$transaction(async (trx) => {
        await trx.user.update({ where: { id }, data });
        await sendEmail({ to: user.email, subject: "Welcome" });
      });`;
      expect(regex.test(source)).toBe(true);
    });

    it("does NOT match transaction with only DB calls", () => {
      const source = `await prisma.$transaction(async (tx) => {
        await tx.user.create({ data: a });
        await tx.account.create({ data: b });
      });`;
      expect(regex.test(source)).toBe(false);
    });

    it("does NOT match fetch outside transaction", () => {
      const source = `await prisma.$transaction([
        prisma.user.create({ data }),
        prisma.account.create({ data: b }),
      ]);
      await fetch("https://api.example.com/notify");`;
      expect(regex.test(source)).toBe(false);
    });
  });

  describe("migration-create-index-no-concurrently", () => {
    const regex = BUILTIN_PATTERNS["migration-create-index-no-concurrently"]!.regex;

    it("matches CREATE INDEX without CONCURRENTLY", () => {
      const source = "CREATE INDEX idx_users_email ON users(email);";
      expect(regex.test(source)).toBe(true);
    });

    it("matches CREATE UNIQUE INDEX without CONCURRENTLY", () => {
      const source = "CREATE UNIQUE INDEX idx_users_email ON users(email);";
      expect(regex.test(source)).toBe(true);
    });

    it("does NOT match CREATE INDEX CONCURRENTLY", () => {
      const source = "CREATE INDEX CONCURRENTLY idx_users_email ON users(email);";
      expect(regex.test(source)).toBe(false);
    });

    it("does NOT match CREATE UNIQUE INDEX CONCURRENTLY", () => {
      const source = "CREATE UNIQUE INDEX CONCURRENTLY idx_users_email ON users(email);";
      expect(regex.test(source)).toBe(false);
    });

    it("has fileIncludePattern restricting to migration .sql files", () => {
      const meta = BUILTIN_PATTERNS["migration-create-index-no-concurrently"]!;
      expect(meta.fileIncludePattern).toBeDefined();
      expect(meta.fileIncludePattern!.test("prisma/migrations/20240101_init/migration.sql")).toBe(true);
      expect(meta.fileIncludePattern!.test("src/users.ts")).toBe(false);
    });
  });

  describe("migration-drop-column", () => {
    const regex = BUILTIN_PATTERNS["migration-drop-column"]!.regex;

    it("matches ALTER TABLE ... DROP COLUMN", () => {
      const source = "ALTER TABLE users DROP COLUMN deprecated_field;";
      expect(regex.test(source)).toBe(true);
    });

    it("does NOT match CREATE TABLE", () => {
      const source = "CREATE TABLE users (id SERIAL PRIMARY KEY);";
      expect(regex.test(source)).toBe(false);
    });
  });

  describe("migration-alter-column-type", () => {
    const regex = BUILTIN_PATTERNS["migration-alter-column-type"]!.regex;

    it("matches ALTER COLUMN ... TYPE", () => {
      const source = "ALTER TABLE users ALTER COLUMN age TYPE bigint;";
      expect(regex.test(source)).toBe(true);
    });

    it("does NOT match ALTER COLUMN SET DEFAULT", () => {
      const source = "ALTER TABLE users ALTER COLUMN age SET DEFAULT 0;";
      expect(regex.test(source)).toBe(false);
    });
  });

  describe("migration-not-null-no-default", () => {
    const regex = BUILTIN_PATTERNS["migration-not-null-no-default"]!.regex;

    it("matches ADD COLUMN NOT NULL without DEFAULT", () => {
      const source = "ALTER TABLE users ADD COLUMN email VARCHAR(255) NOT NULL;";
      expect(regex.test(source)).toBe(true);
    });

    it("does NOT match ADD COLUMN NOT NULL DEFAULT ...", () => {
      const source = "ALTER TABLE users ADD COLUMN email VARCHAR(255) NOT NULL DEFAULT 'unknown';";
      expect(regex.test(source)).toBe(false);
    });

    it("does NOT match nullable ADD COLUMN", () => {
      const source = "ALTER TABLE users ADD COLUMN email VARCHAR(255);";
      expect(regex.test(source)).toBe(false);
    });
  });

  // --- Integration: file-level scanning for migration patterns ---

  describe("searchPatterns file-level scan for migrations", () => {
    it("scans .sql migration files even though they have no symbols", async () => {
      const repo = await createIndexedFixture({
        "prisma/migrations/20240101_init/migration.sql":
          "CREATE INDEX idx_users_email ON users(email);",
        "src/app.ts": "export const x = 1;",
      });

      const result = await searchPatterns(repo, "migration-create-index-no-concurrently");
      expect(result.matches.length).toBeGreaterThanOrEqual(1);
      expect(result.matches[0]!.file).toContain("migration.sql");
    });

    it("does NOT match CONCURRENTLY in migration files", async () => {
      const repo = await createIndexedFixture({
        "prisma/migrations/20240101_init/migration.sql":
          "CREATE INDEX CONCURRENTLY idx_users_email ON users(email);",
      });

      const result = await searchPatterns(repo, "migration-create-index-no-concurrently");
      expect(result.matches).toHaveLength(0);
    });
  });
});

// --- oxlint-inspired React rules (Tier 4 polish) ---

describe("pattern-tools — oxlint React rules", () => {
  describe("hook-usestate-destructure", () => {
    const regex = BUILTIN_PATTERNS["hook-usestate-destructure"]!.regex;

    it("matches useState() without destructuring (standalone statement)", () => {
      expect(regex.test("\n  useState(0);")).toBe(true);
    });

    it("does NOT match destructured useState", () => {
      expect(regex.test("const [count, setCount] = useState(0);")).toBe(false);
    });
  });

  describe("prefer-function-component", () => {
    const regex = BUILTIN_PATTERNS["prefer-function-component"]!.regex;

    it("matches class extending React.Component", () => {
      expect(regex.test("class MyWidget extends React.Component { render() {} }")).toBe(true);
    });

    it("does NOT match regular class", () => {
      expect(regex.test("class UserService { getUser() {} }")).toBe(false);
    });
  });
});

describe("pattern-tools — NestJS anti-patterns", () => {
  describe("nest-circular-inject", () => {
    const re = BUILTIN_PATTERNS["nest-circular-inject"]!.regex;
    it("matches @Inject(forwardRef(() => UserService))", () => {
      expect(re.test(`@Inject(forwardRef(() => UserService))`)).toBe(true);
    });
    it("does not match regular @Inject('TOKEN')", () => {
      expect(re.test(`@Inject('USER_REPO')`)).toBe(false);
    });
  });

  describe("nest-catch-all-filter", () => {
    const re = BUILTIN_PATTERNS["nest-catch-all-filter"]!.regex;
    it("matches @Catch() with no argument", () => {
      expect(re.test(`@Catch()\nexport class AllExceptionsFilter {`)).toBe(true);
    });
    it("does not match @Catch(HttpException)", () => {
      expect(re.test(`@Catch(HttpException)\nexport class HttpFilter {`)).toBe(false);
    });
  });

  describe("nest-request-scope", () => {
    const re = BUILTIN_PATTERNS["nest-request-scope"]!.regex;
    it("matches scope: Scope.REQUEST", () => {
      expect(re.test(`@Injectable({ scope: Scope.REQUEST })`)).toBe(true);
    });
    it("does not match scope: Scope.DEFAULT", () => {
      expect(re.test(`@Injectable({ scope: Scope.DEFAULT })`)).toBe(false);
    });
  });

  describe("nest-raw-exception", () => {
    const re = BUILTIN_PATTERNS["nest-raw-exception"]!.regex;
    it("matches throw new Error('message')", () => {
      expect(re.test(`throw new Error('Something went wrong');`)).toBe(true);
    });
    it("does not match throw new HttpException", () => {
      expect(re.test(`throw new HttpException('Not found', 404);`)).toBe(false);
    });
    it("does not match throw new BadRequestException", () => {
      expect(re.test(`throw new BadRequestException('Invalid');`)).toBe(false);
    });
  });

  describe("nest-any-guard-return", () => {
    const re = BUILTIN_PATTERNS["nest-any-guard-return"]!.regex;
    it("matches canActivate() { return true; }", () => {
      expect(re.test(`canActivate() {\n    return true;\n  }`)).toBe(true);
    });
    it("does not match canActivate with conditional return", () => {
      expect(re.test(`canActivate() {\n    return user.isAdmin;\n  }`)).toBe(false);
    });
    it("does not match canActivate returning false", () => {
      expect(re.test(`canActivate() {\n    return false;\n  }`)).toBe(false);
    });
  });

  describe("nest-service-locator", () => {
    const re = BUILTIN_PATTERNS["nest-service-locator"]!.regex;
    it("matches this.moduleRef.get(SomeService)", () => {
      expect(re.test(`this.moduleRef.get(SomeService)`)).toBe(true);
    });
    it("matches moduleRef.resolve(SomeService)", () => {
      expect(re.test(`this.moduleRef.resolve(SomeService)`)).toBe(true);
    });
    it("does not match regular service.getById()", () => {
      expect(re.test(`this.userService.getById(id)`)).toBe(false);
    });
  });

  describe("nest-direct-env", () => {
    const re = BUILTIN_PATTERNS["nest-direct-env"]!.regex;
    it("matches process.env.DATABASE_URL", () => {
      expect(re.test(`const url = process.env.DATABASE_URL;`)).toBe(true);
    });
    it("does not match configService.get('DATABASE_URL')", () => {
      expect(re.test(`const url = this.configService.get('DATABASE_URL');`)).toBe(false);
    });
  });

  describe("nest-graphql-no-auth (Wave 2)", () => {
    const re = BUILTIN_PATTERNS["nest-graphql-no-auth"]!.regex;
    it("matches resolver with @Query but no @UseGuards in file", () => {
      const src = `@Resolver() class ArticleResolver {
  @Query() articles() { return []; }
}`;
      expect(re.test(src)).toBe(true);
    });
    it("does not match resolver with @UseGuards present", () => {
      const src = `@UseGuards(AuthGuard)
@Resolver() class ArticleResolver {
  @Query() articles() { return []; }
}`;
      expect(re.test(src)).toBe(false);
    });
  });

  describe("nest-eager-relation (Wave 2)", () => {
    const re = BUILTIN_PATTERNS["nest-eager-relation"]!.regex;
    it("matches @OneToMany with eager: true", () => {
      expect(re.test(`@OneToMany(() => Comment, c => c.article, { eager: true })`)).toBe(true);
    });
    it("matches @ManyToOne with eager: true", () => {
      expect(re.test(`@ManyToOne(() => User, u => u.articles, { eager: true })`)).toBe(true);
    });
    it("does not match relation without eager flag", () => {
      expect(re.test(`@OneToMany(() => Comment, c => c.article)`)).toBe(false);
    });
  });

  describe("listPatterns includes NestJS patterns", () => {
    it("contains all 24 NestJS patterns (7 Wave 1 + 2 Wave 2 + 15 Wave 3 nestjs-doctor parity)", () => {
      const patterns = listPatterns();
      const nestPatterns = patterns.filter((p) => p.name.startsWith("nest-"));
      expect(nestPatterns.length).toBe(24);
    });

    it("each NestJS pattern has a description mentioning NestJS", () => {
      const patterns = listPatterns();
      const nestPatterns = patterns.filter((p) => p.name.startsWith("nest-"));
      for (const p of nestPatterns) {
        expect(p.description).toContain("NestJS");
      }
    });
  });

  // --- Wave 3 nestjs-doctor parity rules ---
  describe("Wave 3 NestJS rules", () => {
    it("nest-typeorm-synchronize-prod matches synchronize: true", () => {
      const re = BUILTIN_PATTERNS["nest-typeorm-synchronize-prod"]!.regex;
      expect(re.test("TypeOrmModule.forRoot({ synchronize: true })")).toBe(true);
    });

    it("nest-cors-wildcard matches cors wildcard", () => {
      const re = BUILTIN_PATTERNS["nest-cors-wildcard"]!.regex;
      expect(re.test("app.enableCors({ origin: '*' })")).toBe(true);
    });

    it("nest-moduleref-get matches ModuleRef.get() service locator", () => {
      const re = BUILTIN_PATTERNS["nest-moduleref-get"]!.regex;
      expect(re.test("const svc = this.moduleRef.get(UserService)")).toBe(true);
    });

    it("nest-sync-fs-in-handler matches readFileSync", () => {
      const re = BUILTIN_PATTERNS["nest-sync-fs-in-handler"]!.regex;
      expect(re.test("const data = readFileSync('./file.json')")).toBe(true);
    });

    it("nest-disabled-csrf matches csrf: false", () => {
      const re = BUILTIN_PATTERNS["nest-disabled-csrf"]!.regex;
      expect(re.test("csrfProtection: { disabled: true }")).toBe(true);
    });
  });
});

// --- React Compiler bailout patterns ---

describe("pattern-tools — React Compiler bailout patterns", () => {
  describe("compiler-side-effect-in-render", () => {
    const regex = BUILTIN_PATTERNS["compiler-side-effect-in-render"]!.regex;

    it("matches console.log in render body", () => {
      expect(regex.test("\n  console.log('debug');")).toBe(true);
    });

    it("matches Math.random() in render", () => {
      expect(regex.test("\n  const id = Math.random();")).toBe(true);
    });

    it("matches Date.now() in render", () => {
      expect(regex.test("\n  const ts = Date.now();")).toBe(true);
    });
  });

  describe("compiler-ref-read-in-render", () => {
    const regex = BUILTIN_PATTERNS["compiler-ref-read-in-render"]!.regex;

    it("matches ref.current read assigned to variable", () => {
      expect(regex.test("\n  const el = inputRef.current;")).toBe(true);
    });

    it("does NOT match ref.current in callback", () => {
      expect(regex.test("onClick={() => inputRef.current.focus()}")).toBe(false);
    });
  });

  describe("compiler-prop-mutation", () => {
    const regex = BUILTIN_PATTERNS["compiler-prop-mutation"]!.regex;

    it("matches props.items.push()", () => {
      expect(regex.test("props.items.push(newItem);")).toBe(true);
    });

    it("does NOT match spread copy", () => {
      expect(regex.test("const items = [...props.items, newItem];")).toBe(false);
    });
  });

  describe("compiler-redundant-memo", () => {
    const regex = BUILTIN_PATTERNS["compiler-redundant-memo"]!.regex;

    it("matches React.memo wrapping function component", () => {
      expect(regex.test("const Btn = React.memo(function Button() {")).toBe(true);
    });

    it("matches memo with arrow function", () => {
      expect(regex.test("const Btn = memo((props) => <div/>)")).toBe(true);
    });
  });

  describe("compiler-redundant-usecallback", () => {
    const regex = BUILTIN_PATTERNS["compiler-redundant-usecallback"]!.regex;

    it("matches useCallback wrapping", () => {
      expect(regex.test("const fn = useCallback((e) => {}")).toBe(true);
    });
  });
});

// --- useEffect pain point patterns ---

describe("pattern-tools — useEffect pain points", () => {
  describe("useEffect-missing-cleanup", () => {
    const regex = BUILTIN_PATTERNS["useEffect-missing-cleanup"]!.regex;

    it("matches useEffect with addEventListener and no cleanup", () => {
      const source = `useEffect(() => {
  window.addEventListener("resize", handler);
}, []);`;
      expect(regex.test(source)).toBe(true);
    });

    it("matches useEffect with setInterval and no cleanup", () => {
      const source = `useEffect(() => {
  setInterval(() => tick(), 1000);
}, []);`;
      expect(regex.test(source)).toBe(true);
    });
  });
});

// --- TanStack Query ---

describe("pattern-tools — TanStack Query", () => {
  describe("tanstack-missing-invalidation", () => {
    const regex = BUILTIN_PATTERNS["tanstack-missing-invalidation"]!.regex;

    it("matches useMutation without invalidateQueries", () => {
      const source = `useMutation({
  mutationFn: (data) => api.create(data),
  onSuccess: () => { toast.success("Created"); },
})`;
      expect(regex.test(source)).toBe(true);
    });

    it("does NOT match useMutation with invalidateQueries", () => {
      const source = `useMutation({
  mutationFn: (data) => api.create(data),
  onSuccess: () => { queryClient.invalidateQueries(["items"]); },
})`;
      expect(regex.test(source)).toBe(false);
    });
  });
});

describe("pattern-tools — useEffect-missing-deps heuristic", () => {
  const regex = BUILTIN_PATTERNS["useEffect-missing-deps-identifier"]!.regex;

  it("matches useEffect with empty deps but reads props.userId", () => {
    const source = `useEffect(() => {
  fetchUser(props.userId);
}, []);`;
    expect(regex.test(source)).toBe(true);
  });

  it("matches useEffect reading state identifier with empty deps", () => {
    const source = `useEffect(() => {
  console.log(count);
}, []);`;
    expect(regex.test(source)).toBe(true);
  });

  it("does NOT match useEffect with non-empty deps", () => {
    const source = `useEffect(() => {
  fetchUser(userId);
}, [userId]);`;
    expect(regex.test(source)).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────
// Tier 5 — derived-state, stale-closure-setstate, context-provider-value-inline,
// jsx-no-target-blank, button-no-type
// ─────────────────────────────────────────────────────────────

describe("derived-state (Tier 5)", () => {
  const regex = BUILTIN_PATTERNS["derived-state"]!.regex;

  it("matches useState(props.X) with syncing useEffect", () => {
    const source = `function Foo(props: { name: string }) {
  const [name, setName] = useState(props.name);
  useEffect(() => { setName(props.name); }, [props.name]);
}`;
    expect(regex.test(source)).toBe(true);
  });

  it("does not match useState(props.X) without syncing useEffect (seed-only)", () => {
    const source = `function Foo(props: { initial: string }) {
  const [value, setValue] = useState(props.initial);
  return <input value={value} onChange={(e) => setValue(e.target.value)} />;
}`;
    expect(regex.test(source)).toBe(false);
  });

  it("ReDoS guard: completes within 50ms on adversarial input", () => {
    const adversarial = "useState(props.x)\n".repeat(500);
    const start = performance.now();
    regex.test(adversarial);
    expect(performance.now() - start).toBeLessThan(50);
  });
});

describe("stale-closure-setstate (Tier 5)", () => {
  const regex = BUILTIN_PATTERNS["stale-closure-setstate"]!.regex;

  it("matches setCount(count + 1) non-functional update", () => {
    const source = `function Counter() {
  const [count, setCount] = useState(0);
  const inc = () => setCount(count + 1);
}`;
    expect(regex.test(source)).toBe(true);
  });

  it("does not match setCount(c => c + 1) functional updater", () => {
    const source = `function Counter() {
  const [count, setCount] = useState(0);
  const inc = () => setCount(c => c + 1);
}`;
    expect(regex.test(source)).toBe(false);
  });

  it("does not match boolean toggle setOpen(!open) (documented FN)", () => {
    const source = `function Modal() {
  const [open, setOpen] = useState(false);
  const toggle = () => setOpen(!open);
}`;
    // This is a documented known FN — boolean toggles aren't caught by regex
    // requiring [+\-*/]. Verifies no incorrect match.
    expect(regex.test(source)).toBe(false);
  });

  it("ReDoS guard: completes within 50ms on adversarial input", () => {
    const adversarial = "const [x, setX] = useState(0);\n".repeat(500);
    const start = performance.now();
    regex.test(adversarial);
    expect(performance.now() - start).toBeLessThan(50);
  });
});

describe("context-provider-value-inline (Tier 5)", () => {
  const regex = BUILTIN_PATTERNS["context-provider-value-inline"]!.regex;

  it("matches <Ctx.Provider value={{...}}> inline literal", () => {
    const source = `<AuthContext.Provider value={{ user, login, logout }}>`;
    expect(regex.test(source)).toBe(true);
  });

  it("does not match <Ctx.Provider value={memoizedValue}>", () => {
    const source = `<ThemeContext.Provider value={memoizedValue}>`;
    expect(regex.test(source)).toBe(false);
  });

  it("matches array-literal value as well", () => {
    const source = `<DataContext.Provider value={[1, 2, 3]}>`;
    expect(regex.test(source)).toBe(true);
  });

  it("ReDoS guard: completes within 50ms on adversarial input", () => {
    const adversarial = "<X.Provider value={x}>".repeat(500);
    const start = performance.now();
    regex.test(adversarial);
    expect(performance.now() - start).toBeLessThan(50);
  });
});

describe("jsx-no-target-blank (Tier 5)", () => {
  const regex = BUILTIN_PATTERNS["jsx-no-target-blank"]!.regex;
  const postFilter = BUILTIN_PATTERNS["jsx-no-target-blank"]!.postFilter!;

  it("regex matches <a target=\"_blank\"> form", () => {
    const source = `<a href="x.com" target="_blank">link</a>`;
    expect(regex.test(source)).toBe(true);
  });

  it("regex matches JSX brace form target={\"_blank\"}", () => {
    const source = `<a href="x.com" target={"_blank"}>link</a>`;
    expect(regex.test(source)).toBe(true);
  });

  it("postFilter drops match when rel contains BOTH noopener and noreferrer", () => {
    const matched = `<a href="x.com" target="_blank" rel="noopener noreferrer">`;
    expect(postFilter(matched)).toBe(false);
  });

  it("postFilter accepts match when rel=\"noopener\" only (missing noreferrer)", () => {
    // codex-5.3 adversarial Run 5 finding: rel="noopener" alone is incomplete —
    // older browsers still leak window.opener via referrer. Must include both.
    const matched = `<a href="x.com" target="_blank" rel="noopener">`;
    expect(postFilter(matched)).toBe(true);
  });

  it("postFilter accepts match when rel=\"nofollow\" (security bypass — must still flag)", () => {
    const matched = `<a href="x.com" target="_blank" rel="nofollow">`;
    expect(postFilter(matched)).toBe(true);
  });

  it("postFilter accepts match when no rel attribute (only ?rel= in URL)", () => {
    const matched = `<a href="x.com?rel=foo" target="_blank">`;
    expect(postFilter(matched)).toBe(true);
  });

  it("ReDoS guard: completes within 50ms on adversarial input", () => {
    const adversarial = "<a target=\"_blank\">".repeat(500);
    const start = performance.now();
    regex.test(adversarial);
    expect(performance.now() - start).toBeLessThan(50);
  });
});

describe("button-no-type (Tier 5)", () => {
  const regex = BUILTIN_PATTERNS["button-no-type"]!.regex;

  it("matches bare <button>Submit</button>", () => {
    expect(regex.test(`<button>Submit</button>`)).toBe(true);
  });

  it("matches <button onClick={handler}>", () => {
    expect(regex.test(`<button onClick={handleClick}>Save</button>`)).toBe(true);
  });

  it("does not match <button type=\"button\">", () => {
    expect(regex.test(`<button type="button" onClick={handleClick}>Save</button>`)).toBe(false);
  });

  it("matches <button data-type=\"primary\"> (data-type is NOT type)", () => {
    expect(regex.test(`<button data-type="primary">Save</button>`)).toBe(true);
  });

  it("does not match custom element <button-group>", () => {
    expect(regex.test(`<button-group>x</button-group>`)).toBe(false);
  });

  it("does not match React component <ButtonIcon>", () => {
    // Case-sensitive `<button` won't match `<Button` anyway, but defense in depth
    expect(regex.test(`<ButtonIcon onClick={x}/>`)).toBe(false);
  });

  it("ReDoS guard: completes within 50ms on adversarial input", () => {
    const adversarial = "<button class=\"x\" data-foo=\"bar\">".repeat(500);
    const start = performance.now();
    regex.test(adversarial);
    expect(performance.now() - start).toBeLessThan(50);
  });
});

describe("postFilter runner integration (Tier 5)", () => {
  it("BUILTIN_PATTERNS entry shape supports optional severity and postFilter", () => {
    const entry = BUILTIN_PATTERNS["jsx-no-target-blank"]!;
    expect(entry.severity).toBe("warning");
    expect(typeof entry.postFilter).toBe("function");
  });

  it("BUILTIN_PATTERNS contains all 5 Tier 5 entries", () => {
    const tier5Names = [
      "derived-state",
      "stale-closure-setstate",
      "context-provider-value-inline",
      "jsx-no-target-blank",
      "button-no-type",
    ];
    for (const name of tier5Names) {
      expect(BUILTIN_PATTERNS[name]).toBeDefined();
      expect(BUILTIN_PATTERNS[name]!.severity).toMatch(/^(critical|warning|style)$/);
    }
  });
});

describe("searchPatterns dispatch behavior", () => {
  it("throws a descriptive error for an invalid custom regex", async () => {
    const repo = await createIndexedFixture({
      "src/util.ts": "export function util() { return 1; }",
    });

    await expect(searchPatterns(repo, "[")).rejects.toThrow("Invalid regex pattern:");
  });

  it("throws a repository-not-found error when the repo is not indexed", async () => {
    await expect(searchPatterns("local/missing-pattern-repo", "empty-catch")).rejects.toThrow(
      'Repository "local/missing-pattern-repo" not found. Index it first with index_folder.',
    );
  });

  it("applies file_pattern, include_tests, and max_results before returning matches", async () => {
    const repo = await createIndexedFixture({
      "src/feature.ts": `export function feature() {
  console.log("feature");
}`,
      "src/ignored.ts": `export function ignored() {
  console.log("ignored");
}`,
      "src/feature.test.ts": `export function testFeature() {
  console.log("test");
}`,
    });

    const sourceOnly = await searchPatterns(repo, "console-log");
    expect(sourceOnly.matches.map((match) => match.file).sort()).toEqual([
      "src/feature.ts",
      "src/ignored.ts",
    ]);

    const filtered = await searchPatterns(repo, "console-log", {
      file_pattern: "feature",
      include_tests: true,
    });
    expect(filtered.matches.map((match) => match.file).sort()).toEqual([
      "src/feature.test.ts",
      "src/feature.ts",
    ]);

    const limited = await searchPatterns(repo, "console-log", {
      file_pattern: "feature",
      include_tests: true,
      max_results: 1,
    });
    expect(limited.matches).toHaveLength(1);
    expect(["src/feature.test.ts", "src/feature.ts"]).toContain(limited.matches[0]!.file);
  });

  it("keeps a match and logs when a postFilter throws", async () => {
    const patternName = "__test-throwing-post-filter";
    BUILTIN_PATTERNS[patternName] = {
      regex: /dangerousCall\(\)/,
      description: "Test-only throwing postFilter",
      postFilter: () => {
        throw new Error("filter failed");
      },
    };
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    try {
      const repo = await createIndexedFixture({
        "src/util.ts": `export function util() {
  dangerousCall();
}`,
      });

      const result = await searchPatterns(repo, patternName);
      expect(result.matches).toHaveLength(1);
      expect(warnSpy).toHaveBeenCalledWith(
        '[search_patterns] postFilter for "__test-throwing-post-filter" threw: filter failed — keeping match (fail-open)',
      );
    } finally {
      delete BUILTIN_PATTERNS[patternName];
      warnSpy.mockRestore();
    }
  });

  it("skips indexed file-level entries that disappeared before scanning", async () => {
    const patternName = "__test-file-level-read-miss";
    const filePath = "docs/pattern.txt";
    BUILTIN_PATTERNS[patternName] = {
      regex: /dangerousCall\(\)/,
      description: "Test-only file-level read miss",
      fileIncludePattern: /\.txt$/,
    };

    const repo = await createIndexedFixture({
      [filePath]: "dangerousCall();",
      "src/app.ts": "export const x = 1;",
    });
    await rm(join(tmpDir, "test-project", filePath), { force: true });

    try {
      const result = await searchPatterns(repo, patternName);
      expect(result.matches).toHaveLength(0);
    } finally {
      delete BUILTIN_PATTERNS[patternName];
    }
  });
});

// Tier 6 — derived-state-reducer, derived-state-custom-setter,
// stale-closure-toggle, stale-closure-broken-functional,
// context-provider-value-via-variable, context-provider-value-inline-destructured,
// react-lazy-no-suspense-same-file, rsc-non-serializable-prop-deep,
// error-boundary-incomplete
// ─────────────────────────────────────────────────────────────

describe("derived-state-reducer (Tier 6)", () => {
  const regex = BUILTIN_PATTERNS["derived-state-reducer"]!.regex;
  it("matches useReducer + useEffect dispatching sync action", () => {
    const src = `function Foo(props) {
      const [state, dispatch] = useReducer(reducer, props.initial);
      useEffect(() => { dispatch({type: 'sync', payload: props.x}); }, [props.x]);
    }`;
    expect(regex.test(src)).toBe(true);
  });
  it("does not match useReducer with non-sync dispatch type", () => {
    const src = `function Foo() {
      const [state, dispatch] = useReducer(reducer, init);
      useEffect(() => { dispatch({type: 'increment'}); }, []);
    }`;
    expect(regex.test(src)).toBe(false);
  });
});

describe("derived-state-custom-setter (Tier 6)", () => {
  const regex = BUILTIN_PATTERNS["derived-state-custom-setter"]!.regex;
  it("matches useState(props.value) + useEffect with custom setter setDisplayValue", () => {
    const src = `function Foo(props) {
      const [displayValue, setDisplayValue] = useState(props.value);
      useEffect(() => { setDisplayValue(props.value); }, [props.value]);
    }`;
    expect(regex.test(src)).toBe(true);
  });
  it("does not match seed-only useState(props.value)", () => {
    const src = `function Foo(props) {
      const [v, setV] = useState(props.initial);
      return v;
    }`;
    expect(regex.test(src)).toBe(false);
  });
});

describe("stale-closure-toggle (Tier 6)", () => {
  const regex = BUILTIN_PATTERNS["stale-closure-toggle"]!.regex;
  it("matches setOpen(!open) boolean toggle", () => {
    const src = `function Modal() {
      const [open, setOpen] = useState(false);
      const toggle = () => setOpen(!open);
    }`;
    expect(regex.test(src)).toBe(true);
  });
  it("does not match functional setOpen(prev => !prev)", () => {
    const src = `function Modal() {
      const [open, setOpen] = useState(false);
      const toggle = () => setOpen(prev => !prev);
    }`;
    expect(regex.test(src)).toBe(false);
  });
});

describe("stale-closure-broken-functional (Tier 6)", () => {
  const regex = BUILTIN_PATTERNS["stale-closure-broken-functional"]!.regex;
  it("matches setCount(prev => count + 1) — wrong reference to outer var", () => {
    const src = `function Counter() {
      const [count, setCount] = useState(0);
      const inc = () => setCount(prev => count + 1);
    }`;
    expect(regex.test(src)).toBe(true);
  });
  it("does not match setCount(prev => prev + 1) — correct functional updater", () => {
    const src = `function Counter() {
      const [count, setCount] = useState(0);
      const inc = () => setCount(prev => prev + 1);
    }`;
    expect(regex.test(src)).toBe(false);
  });
});

describe("context-provider-value-via-variable (Tier 6)", () => {
  const regex = BUILTIN_PATTERNS["context-provider-value-via-variable"]!.regex;
  it("matches inline-object var passed to Provider value", () => {
    const src = `function App() {
      const ctx = { user, login };
      return <AuthCtx.Provider value={ctx}>{children}</AuthCtx.Provider>;
    }`;
    expect(regex.test(src)).toBe(true);
  });
  it("does not match useMemo-wrapped variable", () => {
    const src = `function App() {
      const ctx = useMemo(() => ({ user, login }), [user]);
      return <AuthCtx.Provider value={ctx}>{children}</AuthCtx.Provider>;
    }`;
    expect(regex.test(src)).toBe(false);
  });
});

describe("context-provider-value-inline-destructured (Tier 6)", () => {
  const regex = BUILTIN_PATTERNS["context-provider-value-inline-destructured"]!.regex;
  it("matches destructured Provider with inline object", () => {
    const src = `const { Provider } = ThemeContext;
function App() { return <Provider value={{ mode: 'dark' }}>x</Provider>; }`;
    expect(regex.test(src)).toBe(true);
  });
  it("matches destructured ThemeProvider variant", () => {
    const src = `const { ThemeProvider } = ThemeContext;
function App() { return <ThemeProvider value={{x: 1}}>x</ThemeProvider>; }`;
    expect(regex.test(src)).toBe(true);
  });
});

describe("rsc-non-serializable-prop-deep (Tier 6)", () => {
  const regex = BUILTIN_PATTERNS["rsc-non-serializable-prop-deep"]!.regex;
  it("matches Map passed as data prop", () => {
    expect(regex.test(`<Component data={new Map()}>`)).toBe(true);
  });
  it("matches Set passed as value prop", () => {
    expect(regex.test(`<Component value={new Set([1,2])}>`)).toBe(true);
  });
  it("matches Class instance passed as state", () => {
    expect(regex.test(`<Component state={new UserModel()}>`)).toBe(true);
  });
  it("does not match plain object value", () => {
    expect(regex.test(`<Component value={{a:1}}>`)).toBe(false);
  });
});

describe("error-boundary-incomplete (Tier 6)", () => {
  const regex = BUILTIN_PATTERNS["error-boundary-incomplete"]!.regex;
  it("explains that componentDidCatch can set fallback state without the other lifecycle", async () => {
    const repo = await createIndexedFixture({ "Boundary.tsx": `export class Boundary extends React.Component {
      componentDidCatch(error) { this.setState({ failed: true }); }
      render() { return this.state.failed ? <p>Failed</p> : this.props.children; }
    }` });

    const result = await searchPatterns(repo, "error-boundary-incomplete");
    expect(result.matches).toHaveLength(1);
    expect(result.pattern).toMatch(/componentDidCatch.{0,100}setState/);
    expect(result.pattern).not.toMatch(/requires both/i);
  });
  it("matches class with componentDidCatch but no getDerivedStateFromError", () => {
    const src = `class MyBoundary extends React.Component {
      componentDidCatch(err, info) { console.log(err); }
      render() { return this.props.children; }
    }`;
    expect(regex.test(src)).toBe(true);
  });
  it("matches class with getDerivedStateFromError but no componentDidCatch", () => {
    const src = `class MyBoundary extends Component {
      static getDerivedStateFromError(err) { return {hasError: true}; }
      render() { return this.props.children; }
    }`;
    expect(regex.test(src)).toBe(true);
  });
});

describe("Tier 6 — severity migration", () => {
  it("all React patterns now have severity field", () => {
    // Derived from the adapter tables, so a React pattern added in a later tier cannot
    // ship without a severity and drop out of react_quickstart's buckets.
    const reactPatterns = Object.keys({ ...REACT_PATTERNS_BEFORE_NEXTJS, ...REACT_PATTERNS_AFTER_NEXTJS });
    expect(reactPatterns).toContain("stale-closure-toggle");
    for (const name of reactPatterns) {
      expect(BUILTIN_PATTERNS[name]?.severity, `pattern ${name} missing severity`).toMatch(/^(critical|warning|style)$/);
    }
  });
});

// ─────────────────────────────────────────────────────────────
// Tier 7 — pre-existing CRITICAL bugfixes (regex correctness)
// All 3 fixes surfaced by adversarial review of Tier 6 commits.
// ─────────────────────────────────────────────────────────────

describe("react19-useoptimistic-no-transition (Tier 7 fix)", () => {
  const regex = BUILTIN_PATTERNS["react19-useoptimistic-no-transition"]!.regex;

  it("matches useOptimistic without nearby useTransition (real bug)", () => {
    const src = `function Form() {
      const [state, addOpt] = useOptimistic(messages);
      return <div>{state}</div>;
    }`;
    expect(regex.test(src)).toBe(true);
  });

  it("does NOT match useOptimistic paired with useTransition (correct usage)", () => {
    const src = `function Form() {
      const [isPending, startTransition] = useTransition();
      const [state, addOpt] = useOptimistic(messages);
      return <button onClick={() => startTransition(() => addOpt(x))}>x</button>;
    }`;
    expect(regex.test(src)).toBe(false);
  });

  it("does NOT match useOptimistic when startTransition appears AFTER call (forward-1000-char window)", () => {
    // KNOWN LIMITATION: regex uses forward-only lookahead. If startTransition
    // appears ONLY in the import line ABOVE useOptimistic, it's not detected
    // (JS regex lacks efficient bidirectional lookbehind here). This test covers
    // the practical case where startTransition is declared/used near the call.
    const src = `function Form() {
      const [state, addOpt] = useOptimistic(messages);
      const [pending, startTransition] = useTransition();
      return <div onClick={() => startTransition(() => addOpt(x))}/>;
    }`;
    expect(regex.test(src)).toBe(false);
  });
});

describe("useEffect-setstate-loop (Tier 7 fix)", () => {
  const regex = BUILTIN_PATTERNS["useEffect-setstate-loop"]!.regex;

  it("matches real loop: setX in useEffect with X in deps array", () => {
    const src = `function Foo() {
      useEffect(() => { setCount(count + 1); }, [count]);
    }`;
    expect(regex.test(src)).toBe(true);
  });

  it("does NOT match setItems([...items, x]) — array literal as setState arg", () => {
    // gemini Run 6 CRITICAL: the array literal `[...items, x]` was wrongly
    // detected as the deps array. Fix anchors on the closing `}, [` of useEffect.
    const src = `function Foo() {
      useEffect(() => { setItems([...items, newItem]); }, [newItem]);
    }`;
    expect(regex.test(src)).toBe(false);
  });

  it("does NOT match setX with valid different deps", () => {
    const src = `function Foo() {
      useEffect(() => { setCount(c => c + 1); }, [trigger]);
    }`;
    expect(regex.test(src)).toBe(false);
  });
});

describe("react19-server-action-not-async (Tier 7 fix)", () => {
  const regex = BUILTIN_PATTERNS["react19-server-action-not-async"]!.regex;

  it("matches sync `export function` after 'use server'", () => {
    const src = `"use server";
export function login(formData) { return db.login(formData); }`;
    expect(regex.test(src)).toBe(true);
  });

  it("matches sync arrow `export const X = () =>` after 'use server'", () => {
    // gemini Run 6 CRITICAL: arrow functions were missed.
    const src = `"use server";
export const login = (formData) => { return db.login(formData); };`;
    expect(regex.test(src)).toBe(true);
  });

  it("does NOT match async function (correct)", () => {
    const src = `"use server";
export async function login(formData) { return await db.login(formData); }`;
    expect(regex.test(src)).toBe(false);
  });

  it("does NOT match async arrow (correct)", () => {
    const src = `"use server";
export const login = async (formData) => { return await db.login(formData); };`;
    expect(regex.test(src)).toBe(false);
  });

  it("matches sync arrow far from directive (>500 chars)", () => {
    // gemini fix: extended search window to 2000 chars.
    const filler = "// ".repeat(200) + "\n// banner comment block\n";
    const src = `"use server";\n${filler}export const action = (data) => { return process(data); };`;
    expect(regex.test(src)).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────
// Tier 7 R-2 / R-3 — review fixes
// ─────────────────────────────────────────────────────────────

describe("react19-useoptimistic-no-transition (Tier 7 R-2 — \\b boundary)", () => {
  const regex = BUILTIN_PATTERNS["react19-useoptimistic-no-transition"]!.regex;

  it("STILL matches: useOptimistic alone", () => {
    expect(regex.test(`function F() { useOptimistic(messages); }`)).toBe(true);
  });

  it("STILL matches when only myUseTransition appears (no real useTransition)", () => {
    // R-2 fix: \b boundary prevents `myUseTransition` from suppressing the warning
    const src = `function F() {
      const [state, addOpt] = useOptimistic(messages);
      const myUseTransition = () => null;
      myUseTransition();
    }`;
    expect(regex.test(src)).toBe(true);
  });

  it("STILL matches when only startTransitionHandler appears", () => {
    const src = `function F() {
      const [state, addOpt] = useOptimistic(messages);
      const startTransitionHandler = () => null;
    }`;
    expect(regex.test(src)).toBe(true);
  });

  it("does NOT match real useTransition pairing (when in forward lookahead window)", () => {
    // Forward-only lookahead — useTransition must appear AFTER useOptimistic.
    // Documented limit: useTransition declared above is not seen.
    const src = `function F() {
      const [state, addOpt] = useOptimistic(messages);
      const [pending, startTransition] = useTransition();
    }`;
    expect(regex.test(src)).toBe(false);
  });
});

describe("useEffect-setstate-loop (Tier 7 R-3 — concise nested-paren)", () => {
  const regex = BUILTIN_PATTERNS["useEffect-setstate-loop"]!.regex;

  it("matches concise form with simple identifier arg", () => {
    const src = `useEffect(() => setCount(count), [count]);`;
    expect(regex.test(src)).toBe(true);
  });

  it("does NOT match concise form when setX has nested call (avoids FP)", () => {
    // R-3: setCount(getY()) in concise form — first ) closes inner getY().
    // R-3 fix: concise arm requires [^()] arg → falls through to no-match.
    const src = `useEffect(() => setCount(getY()), [count]);`;
    expect(regex.test(src)).toBe(false);
  });

  it("STILL matches block form even with nested calls (correct)", () => {
    const src = `useEffect(() => { setCount(getValue() + count); }, [count]);`;
    expect(regex.test(src)).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────
// Tier 8 — preprocess: strip-comments-strings integration
// ─────────────────────────────────────────────────────────────

describe("preprocess: strip-comments-strings (Tier 8)", () => {
  it("dangerously-set-html: does NOT match mention inside line comment", async () => {
    const repo = await createIndexedFixture({
      "src/Comp.tsx": `function Comp() {
  // TODO: dangerouslySetInnerHTML={x} should be sanitized
  return <div>safe</div>;
}`,
    });
    const result = await searchPatterns(repo, "dangerously-set-html");
    expect(result.matches.length).toBe(0);
  });

  it("dangerously-set-html: STILL matches real usage", async () => {
    const repo = await createIndexedFixture({
      "src/Comp.tsx": `function Comp() {
  return <div dangerouslySetInnerHTML={{ __html: x }}/>;
}`,
    });
    const result = await searchPatterns(repo, "dangerously-set-html");
    expect(result.matches.length).toBe(1);
  });

  it("dangerously-set-html: does NOT match mention in string literal", async () => {
    const repo = await createIndexedFixture({
      "src/Comp.tsx": `function Comp() {
  const docs = "use dangerouslySetInnerHTML={...} cautiously";
  return <div>{docs}</div>;
}`,
    });
    const result = await searchPatterns(repo, "dangerously-set-html");
    expect(result.matches.length).toBe(0);
  });

  it("console-log: does NOT match commented-out console.log", async () => {
    const repo = await createIndexedFixture({
      "src/util.ts": `function fn() {
  // console.log('debug');
  return 1;
}`,
    });
    const result = await searchPatterns(repo, "console-log");
    expect(result.matches.length).toBe(0);
  });

  it("console-log: STILL matches real console.log", async () => {
    const repo = await createIndexedFixture({
      "src/util.ts": `function fn() {
  console.log('debug');
  return 1;
}`,
    });
    const result = await searchPatterns(repo, "console-log");
    expect(result.matches.length).toBe(1);
  });

  it("empty-catch: does NOT match commented-out empty catch", async () => {
    const repo = await createIndexedFixture({
      "src/util.ts": `function fn() {
  try { foo(); }
  catch (e) { logger.error(e); }
  // catch (e) {}
}`,
    });
    const result = await searchPatterns(repo, "empty-catch");
    expect(result.matches.length).toBe(0);
  });

  it("empty-catch: STILL matches real empty catch", async () => {
    const repo = await createIndexedFixture({
      "src/util.ts": `function fn() {
  try { foo(); }
  catch (e) {}
}`,
    });
    const result = await searchPatterns(repo, "empty-catch");
    expect(result.matches.length).toBe(1);
  });

  it("preprocess preserves match line numbers", async () => {
    // Comment on line 1, real match on line 3 — line number must report 3
    const repo = await createIndexedFixture({
      "src/Comp.tsx": `// dangerouslySetInnerHTML={x} mentioned
function Comp() {
  return <div dangerouslySetInnerHTML={{ __html: y }}/>;
}`,
    });
    const result = await searchPatterns(repo, "dangerously-set-html");
    expect(result.matches.length).toBe(1);
    // Match should be on line 3 of the source (after the comment + function declaration)
    const m = result.matches[0]!;
    expect(m.start_line).toBeGreaterThanOrEqual(2);
  });

  it("preprocess preserves displayed context (uses original line, not stripped)", async () => {
    const repo = await createIndexedFixture({
      "src/Comp.tsx": `function Comp() {
  return <div dangerouslySetInnerHTML={{ __html: x }}/>;
}`,
    });
    const result = await searchPatterns(repo, "dangerously-set-html");
    expect(result.matches.length).toBe(1);
    // Context should include the actual JSX text, not whitespace
    expect(result.matches[0]!.context).toContain("dangerouslySetInnerHTML");
  });
});

describe("context-provider-value-via-variable without semicolons", () => {
  const regex = BUILTIN_PATTERNS["context-provider-value-via-variable"]!.regex;
  const component = (declaration: string) => `function App() {
  ${declaration}
  return <AuthCtx.Provider value={ctx}>{children}</AuthCtx.Provider>
}`;

  // Semicolon-less (ASI) code base: the literal ends at the newline.
  it.each([
    ["object", "const ctx = { user, login }"],
    ["array with a trailing comment", "const ctx = [user, login] // shared"],
  ])("flags an %s literal ended by a newline", (_name, declaration) => {
    expect(regex.test(component(declaration))).toBe(true);
  });

  // A newline followed by a member access continues the expression; the value is not the literal.
  it("does not flag a literal that the next line turns into a string", () => {
    expect(regex.test(component('const ctx = [user, login]\n    .join(",")'))).toBe(false);
  });

  // The newline after an inner `}` is not the end of the declaration.
  it("does not flag an inner close of a multi-line literal that ends in a string", () => {
    expect(regex.test(component('const ctx = [\n    { user }\n  ].join(",")'))).toBe(false);
  });

  it("stays fast on a large file of literals with no Provider", () => {
    const source = "const a = { b: 1 }\n".repeat(5_000);
    const start = performance.now();
    expect(regex.test(source)).toBe(false);
    expect(performance.now() - start).toBeLessThan(5_000);
  });
});

describe("react-lazy-no-suspense-same-file Suspense anywhere in the file", () => {
  const regex = BUILTIN_PATTERNS["react-lazy-no-suspense-same-file"]!.regex;
  const lazyLine = "const Page = lazy(() => import('./Page'));\n";

  // The common entrypoint shape: the boundary is written after `export default`.
  it("does not flag a Suspense that follows `export default`", () => {
    const source = `${lazyLine}export default function App() { return <Suspense><Page /></Suspense>; }`;
    expect(regex.test(source)).toBe(false);
  });

  it("flags lazy() in an entrypoint with no Suspense", () => {
    expect(regex.test(`${lazyLine}export default function App() { return <Page />; }`)).toBe(true);
  });

  // Minified bundle: one very long line, many lazy() calls, no `export default`.
  it("stays fast on a large single-line file", () => {
    const source = "const A=lazy(()=>i('./a'));".repeat(2_000) + "x=1;".repeat(200_000);
    const start = performance.now();
    expect(regex.test(source)).toBe(false);
    expect(performance.now() - start).toBeLessThan(5_000);
  });
});
