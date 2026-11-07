import { createContext, useContext, useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowRight, ArrowUpRight, ChevronDown, Globe } from "lucide-react";
import { authClient } from "../auth";
import { toast } from "../toasts";
import "../landing.css";


type Lang = "ja" | "en";
const EN: Record<string, string> = {"商品PR動画": "Product promo", "商品写真1枚から、紹介に使える短い動画に。": "From a single product photo to a short video you can use for promotion.", "ビューティー": "Beauty", "ブリーフと参考素材から、世界観のある映像に。": "From a brief and reference material to footage with a distinct look.", "お題から、SNSにそのまま出せるクリップに。": "From a prompt to a clip ready to post on social media.", "プログラミングの知識は必要ですか?": "Do I need programming knowledge?", "必要ありません。参考素材やAIノードをつなぐだけで、メディアをつくる手順を組み立てられます。": "No. Connect reference material and AI nodes to build the steps for making media.", "ログインしていない人には共有リンクはどう見えますか?": "How does a shared link look to someone who is not logged in?", "共有リンクを開くと、ワークフローの中身はぼかして表示されます。ログインすると、ぼかしなしで中身を見られます。": "When a shared link is opened, the contents of the workflow are shown blurred. After logging in, you can see the contents without the blur.", "生成に失敗したらクレジットはどうなりますか?": "What happens to credits if a generation fails?", "サーバー側で失敗が確定した生成は、使用したクレジットを全額返却します。": "If a generation is confirmed as failed on the server side, the credits used are returned in full.", "生成した動画はいつまで保存されますか?": "How long are generated videos stored?", "無料・クレジットのみのご利用では、新しく生成した素材の利用期限は取得から30日です。月額プランはプランの保存容量の範囲で保存されます。ワークフロー自体に利用期限はありません。": "On free or credit-only use, newly generated assets are available for 30 days from when they are obtained. With a monthly plan, assets are stored within the plan's storage capacity. Workflows themselves do not expire.", "スタジオを開く": "Open Studio", "はじめる": "Get started", "動画を再生できませんでした。もう一度お試しください。": "Could not play the video. Please try again.", "サンプル": "Sample", "動画を読み込めませんでした。ページを再読み込みしてください。": "Could not load the video. Please reload the page.", "完成動画のサンプル": "Sample finished video", "TEXT / お題": "TEXT / Prompt", "新商品の紹介動画をつくりたい": "I want to make an intro video for a new product", "IMAGE / 素材": "IMAGE / Assets", "参照画像.jpg / 参考動画.mp4": "reference.jpg / reference.mp4", "VIDEO / 映像": "VIDEO / Footage", "3カット、各5秒。BGMも付けて生成": "3 cuts, 5 seconds each. Generated with BGM", "完成動画": "Finished video", "AdSurf トップへ": "AdSurf top", "メインメニュー": "Main menu", "料金": "Pricing", "作例": "Examples", "仕組み": "How it works", "ログイン": "Log in", "AI x メディア制作 // 日本語対応": "AI x Media Creation // Japanese & English", "想像力が、": "Imagination", "作品になる。": "becomes the work.", "ノードをつないで、動画・画像・音声を生成。誰でも想像力を形造れる新時代のワークフロー。": "Connect nodes to generate video, images and audio. A new era of workflows where anyone can give shape to their imagination.", "世界中の人々に共有、販売。": "Share and sell to people around the world.", "造る": "Build", "ノードをつないで作品を造る": "Connect nodes to build your work", "共有する": "Share", "造り方を世界中に教える": "Show the world how you built it", "受け取る": "Earn", "報酬を受け取る": "Receive rewards", "共有した作品から報酬を受け取る": "Receive rewards from the work you share", "最初のワークフローを動かす": "Run your first workflow", "使った分だけ。月額なしで始められます。": "Pay for what you use. Start with no monthly fee.", "よく使う方向けに、クレジットが割安になる月額プランもあります。あなたの使い方に合ったプランを選べます。": "For frequent users, there are also monthly plans that make credits cheaper. Choose the plan that fits how you use it.", "クレジット制": "Credits", "生成した分だけクレジットを消費します。クレジットパックから購入できます。": "Credits are used only for what you generate. You can buy them in credit packs.", "失敗は返却": "Failures are refunded", "失敗が確定した生成のクレジットは返却されます。課金・返却は履歴と残高で確認できます。": "Credits for generations confirmed as failed are returned. Charges and refunds can be checked in your history and balance.", "割安な月額プラン": "Discounted monthly plans", "毎月のクレジットと保存容量が付く月額プランも用意しています。": "We also offer monthly plans that include monthly credits and storage capacity.", "料金の詳細を見る": "See pricing details", "あなたの想像力を形にしよう。": "Give shape to your imagination.", "メディアの幅は無限大。": "The range of media is endless.", "造って、共有して、使われて、また次へ。": "Build, share, get used, and on to the next.", "テキスト、画像、動画、音声のAIをノードでつないで作品を造る。コードは必要ありません。": "Connect text, image, video and audio AI with nodes to build your work. No code required.", "完成したワークフローを、リンクひとつで公開できます。": "Publish a finished workflow with a single link.", "使われる": "Get used", "他の人があなたのワークフローを見られます。あなたの想像力の世界に引き込みましょう。": "Others can see your workflow. Draw them into the world of your imagination.", "他の人があなたのワークフローを使うと、あなたに報酬が生まれます。": "When others use your workflow, you earn rewards.", "公開されたワークフローから勉強して、あなたの作品に。": "Learn from published workflows and make them your own work.", "はじめる前に。": "Before you start.", "最初の作品を、作ろう。": "Make your first work.", "世界中をあなたの想像力で魅了させましょう。": "Captivate the world with your imagination.", "フッター": "Footer", "利用規約": "Terms of Service", "特定商取引法に基づく表記": "Specified Commercial Transactions Act notice", "プライバシーポリシー": "Privacy Policy", "再生": "Play"};
const LangCtx = createContext<Lang>("ja");
function useT() {
  const lang = useContext(LangCtx);
  return (ja: string) => (lang === "en" ? EN[ja] ?? ja : ja);
}
const LANGS: { code: Lang; label: string }[] = [{ code: "ja", label: "日本語" }, { code: "en", label: "English" }];

function LangSelect({ lang, setLang }: { lang: Lang; setLang: (l: Lang) => void }) {
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (!boxRef.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDoc); document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDoc); document.removeEventListener("keydown", onKey); };
  }, [open]);
  const cur = LANGS.find((l) => l.code === lang)!;
  return (
    <div className="land-lang" ref={boxRef}>
      <button type="button" className="land-pill land-lang-btn" aria-haspopup="listbox" aria-expanded={open} aria-label={lang === "en" ? "Language / region" : "言語・地域"} onClick={() => setOpen((o) => !o)}>
        <Globe size={14} aria-hidden="true" />{cur.label}<ChevronDown size={14} aria-hidden="true" className="land-lang-ch" />
      </button>
      {open && (
        <ul className="land-lang-menu" role="listbox">
          {LANGS.map((l) => (
            <li key={l.code} role="option" aria-selected={l.code === lang}>
              <button type="button" onClick={() => { setLang(l.code); setOpen(false); }}>{l.label}{l.code === lang && <span aria-hidden="true">✓</span>}</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const EXAMPLES = [
  { src: "/marketing-examples/marketing-demo.mp4", poster: "/marketing-examples/marketing-demo.jpg", label: "商品PR動画", chain: "IMAGE \u2192 VIDEO \u2192 AUDIO \u2192 EDIT", desc: "商品写真1枚から、紹介に使える短い動画に。", dur: "0:05" },
  { src: "/marketing-examples/marketing-product.mp4", poster: "/marketing-examples/marketing-product.jpg", label: "ビューティー", chain: "TEXT \u2192 IMAGE \u2192 VIDEO \u2192 EDIT", desc: "ブリーフと参考素材から、世界観のある映像に。", dur: "0:08" },
  { src: "/marketing-examples/marketing-ugc.mp4", poster: "/marketing-examples/marketing-ugc-poster.jpg", label: "UGC", chain: "TEXT \u2192 VIDEO \u2192 AUDIO \u2192 EDIT", desc: "お題から、SNSにそのまま出せるクリップに。", dur: "0:12" },
];

const FAQS = [
  { q: "プログラミングの知識は必要ですか?", a: "必要ありません。参考素材やAIノードをつなぐだけで、メディアをつくる手順を組み立てられます。" },
  { q: "ログインしていない人には共有リンクはどう見えますか?", a: "共有リンクを開くと、ワークフローの中身はぼかして表示されます。ログインすると、ぼかしなしで中身を見られます。" },
  { q: "生成に失敗したらクレジットはどうなりますか?", a: "サーバー側で失敗が確定した生成は、使用したクレジットを全額返却します。" },
  { q: "生成した動画はいつまで保存されますか?", a: "無料・クレジットのみのご利用では、新しく生成した素材の利用期限は取得から30日です。月額プランはプランの保存容量の範囲で保存されます。ワークフロー自体に利用期限はありません。" },
];

function PrimaryCta({ signedIn, className, arrow = false }: { signedIn: boolean; className: string; arrow?: boolean }) {
  const t = useT();
  const content = <>{signedIn ? t("スタジオを開く") : t("はじめる")}{arrow && <ArrowRight size={18} aria-hidden="true" className="land-ar" />}</>;
  return signedIn
    ? <Link to="/studio" className={className}>{content}</Link>
    : <Link to="/login" search={{ next: "/studio" }} className={className}>{content}</Link>;
}

function GalleryCard({ src, poster, label, chain, desc, dur }: { src: string; poster: string; label: string; chain: string; desc: string; dur: string }) {
  const t = useT();
  const ref = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const toggle = () => {
    const v = ref.current;
    if (!v) return;
    if (v.paused) {
      void v.play().catch(() => toast(t("動画を再生できませんでした。もう一度お試しください。"), true));
    } else { v.pause(); }
  };
  return (
    <div className="land-wf">
      <div className="land-thumb">
        <span className="land-boxtag">{t("サンプル")}</span>
        <video
          ref={ref}
          src={src}
          poster={poster}
          preload="none"
          playsInline
          controls={playing}
          onClick={toggle}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onError={() => toast(t("動画を読み込めませんでした。ページを再読み込みしてください。"), true)}
        />
        {!playing && <button type="button" className="land-lp" onClick={toggle} aria-label={t("再生") + ": " + t(label)} />}
        {!playing && <span className="land-dur">{dur}</span>}
      </div>
      <div className="land-info">
        <h3>{t(label)}</h3>
        <div className="land-chain">{chain}</div>
        <p className="land-d">{t(desc)}</p>
      </div>
    </div>
  );
}

type NodeStatus = "idle" | "running" | "done";
const NODE_IDS = ["A", "B", "C", "E"] as const;
const NODE_DUR: Record<string, number> = { A: 500, B: 900, C: 1400, E: 600 };
const NODE_LAYOUT: Record<string, ["l" | "r", number]> = { A: ["l", 18], B: ["r", 112], C: ["l", 214], E: ["r", 312] };
const NODE_EDGES: [string, string][] = [["A", "B"], ["B", "C"], ["C", "E"]];

function OutVideo() {
  const t = useT();
  return (
    <video
      src="/marketing-examples/marketing-demo.mp4"
      poster="/marketing-examples/marketing-demo.jpg"
      autoPlay
      muted
      loop
      playsInline
      preload="auto"
      aria-label={t("完成動画のサンプル")}
    />
  );
}

function NodeBoard() {
  const t = useT();
  const boardRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [status, setStatus] = useState<Record<string, NodeStatus>>({ A: "idle", B: "idle", C: "idle", E: "idle" });
  const movedRef = useRef(false);
  const pathsRef = useRef<SVGPathElement[]>([]);

  // Layout, wires, drag — direct DOM like the reference, React owns only run state.
  useEffect(() => {
    const board = boardRef.current;
    const svg = svgRef.current;
    if (!board || !svg) return;
    const nodes: Record<string, HTMLElement> = {};
    board.querySelectorAll<HTMLElement>(".land-gnode").forEach((n) => { nodes[n.dataset.id!] = n; });
    const M = 14;
    const NS = "http://www.w3.org/2000/svg";
    const paths: SVGPathElement[] = NODE_EDGES.map(() => {
      const p = document.createElementNS(NS, "path");
      p.setAttribute("class", "land-wire");
      svg.appendChild(p);
      return p;
    });
    pathsRef.current = paths;
    const port = (n: HTMLElement, side: "in" | "out") => ({ x: n.offsetLeft + (side === "out" ? n.offsetWidth : 0), y: n.offsetTop + n.offsetHeight / 2 });
    const draw = () => {
      NODE_EDGES.forEach((e, i) => {
        const a = port(nodes[e[0]], "out"), b = port(nodes[e[1]], "in");
        const dx = Math.max(40, Math.abs(b.x - a.x) * 0.5);
        paths[i].setAttribute("d", `M${a.x} ${a.y} C${a.x + dx} ${a.y} ${b.x - dx} ${b.y} ${b.x} ${b.y}`);
      });
    };
    const place = () => {
      const W = board.clientWidth;
      Object.keys(NODE_LAYOUT).forEach((k) => {
        const n = nodes[k];
        n.style.left = (NODE_LAYOUT[k][0] === "l" ? M : Math.max(M, W - n.offsetWidth - M)) + "px";
        n.style.top = NODE_LAYOUT[k][1] + "px";
      });
      draw();
    };
    place();
    const ro = new ResizeObserver(() => { if (movedRef.current) draw(); else place(); });
    ro.observe(board);
    if (document.fonts?.ready) document.fonts.ready.then(() => { if (movedRef.current) draw(); else place(); });

    return () => { ro.disconnect(); paths.forEach((p) => p.remove()); };
  }, []);

  const FAST = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, FAST ? 0 : ms));
  const pulse = (i: number) => new Promise<void>((resolve) => {
    const p = pathsRef.current[i];
    if (!p) { resolve(); return; }
    p.classList.add("land-live");
    if (FAST) { resolve(); return; }
    const svg = svgRef.current!;
    const len = p.getTotalLength();
    const c = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    c.setAttribute("r", "6"); c.setAttribute("class", "land-pulse");
    svg.appendChild(c);
    const t0 = performance.now(), dur = 650;
    const f = (t: number) => {
      const k = Math.min(1, (t - t0) / dur), pt = p.getPointAtLength(len * k);
      c.setAttribute("cx", String(pt.x)); c.setAttribute("cy", String(pt.y));
      if (k < 1) requestAnimationFrame(f); else { c.remove(); resolve(); }
    };
    requestAnimationFrame(f);
  });

  // Continuous, non-interactive demo: run the chain, hold on the result, reset, repeat.
  useEffect(() => {
    let alive = true;
    const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
    const idle = { A: "idle", B: "idle", C: "idle", E: "idle" } as Record<string, NodeStatus>;
    (async () => {
      await sleep(600);
      while (alive) {
        setStatus(idle);
        pathsRef.current.forEach((p) => p.classList.remove("land-live"));
        await sleep(FAST ? 0 : 700);
        for (let i = 0; i < NODE_IDS.length && alive; i++) {
          const id = NODE_IDS[i];
          setStatus((st) => ({ ...st, [id]: "running" }));
          await wait(NODE_DUR[id]);
          if (!alive) return;
          setStatus((st) => ({ ...st, [id]: "done" }));
          if (i < NODE_EDGES.length) await pulse(i);
        }
        if (FAST) return; // reduced motion: stop on the finished state
        await sleep(4500);
      }
    })();
    return () => { alive = false; };
  }, []);

  const nodeClass = (id: string) =>
    "land-gnode" + (status[id] === "running" ? " land-running" : status[id] === "done" ? " land-done" : "");

  return (
    <>
      <div className="land-stage land-dots" id="board" aria-hidden="true">
        <div className="land-board" ref={boardRef}>
          <svg className="land-wires" ref={svgRef} aria-hidden="true" />
          <div className={nodeClass("A")} data-id="A" style={{ ["--dur" as string]: `${NODE_DUR.A}ms` }}>
            <header>{t("TEXT / お題")}<span className="land-st">✓</span></header>
            <div className="land-gbody">{t("新商品の紹介動画をつくりたい")}</div>
            <div className="land-prog" /><i className="land-port land-out" />
          </div>
          <div className={nodeClass("B")} data-id="B" style={{ ["--dur" as string]: `${NODE_DUR.B}ms` }}>
            <header>{t("IMAGE / 素材")}<span className="land-st">✓</span></header>
            <div className="land-gbody">{t("参照画像.jpg / 参考動画.mp4")}</div>
            <div className="land-prog" /><i className="land-port land-in" /><i className="land-port land-out" />
          </div>
          <div className={nodeClass("C")} data-id="C" style={{ ["--dur" as string]: `${NODE_DUR.C}ms` }}>
            <header>{t("VIDEO / 映像")}<span className="land-st">✓</span></header>
            <div className="land-gbody">{t("3カット、各5秒。BGMも付けて生成")}</div>
            <div className="land-prog" /><i className="land-port land-in" /><i className="land-port land-out" />
          </div>
          <div className={nodeClass("E")} data-id="E" style={{ ["--dur" as string]: `${NODE_DUR.E}ms` }}>
            <header>OUTPUT<span className="land-st">✓</span></header>
            <div className="land-gbody">{t("完成動画")}
              <div className="land-shot">
                {status.E === "done" ? <OutVideo /> : <span>OUTPUT</span>}
              </div>
            </div>
            <div className="land-prog" /><i className="land-port land-in" />
          </div>
        </div>
      </div>
      <div className="land-metric" aria-hidden="true">
        <div className="land-mk"><i /><i /><i /><span className="land-tag">WORKFLOW</span></div>
        <div className="land-flow">
          {NODE_IDS.map((id, i) => (
            <span key={id} className={"land-chip" + (status[id] === "running" ? " land-on" : status[id] === "done" ? " land-ok" : "")}>
              {["TEXT", "IMAGE", "VIDEO", "OUTPUT"][i]}
            </span>
          ))}
        </div>
        <div className="land-track"><i style={{ width: `${NODE_IDS.filter((id) => status[id] === "done").length * 25}%` }} /></div>
        <div className="land-stages"><span>INPUT</span><span>GENERATE</span><span>OUTPUT</span></div>
      </div>
    </>
  );
}

export function LandingPage() {
  const [lang, setLangState] = useState<Lang>(() => {
    try { return localStorage.getItem("adsurf-lang") === "en" ? "en" : "ja"; } catch { return "ja"; }
  });
  const setLang = (l: Lang) => { setLangState(l); try { localStorage.setItem("adsurf-lang", l); } catch { /* noop */ } };
  useEffect(() => {
    document.documentElement.lang = lang;
    return () => { document.documentElement.lang = "ja"; };
  }, [lang]);
  return <LangCtx.Provider value={lang}><LandingInner lang={lang} setLang={setLang} /></LangCtx.Provider>;
}

function LandingInner({ lang, setLang }: { lang: Lang; setLang: (l: Lang) => void }) {
  const t = useT();
  const session = authClient.useSession();
  const signedIn = Boolean(session.data?.user);

  // Smooth in-page anchor scrolling (reference had html { scroll-behavior: smooth }).
  useEffect(() => {
    const land = document.querySelector(".land");
    if (!land) return;
    const fast = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const onClick = (e: Event) => {
      const a = (e.target as HTMLElement).closest?.("a[href^='#']") as HTMLAnchorElement | null;
      if (!a) return;
      const id = a.getAttribute("href");
      if (!id || id === "#") return;
      const el = document.querySelector(id);
      if (!el) return;
      e.preventDefault();
      el.scrollIntoView({ behavior: fast ? "auto" : "smooth", block: "start" });
    };
    land.addEventListener("click", onClick);
    return () => land.removeEventListener("click", onClick);
  }, []);

  return (
    <div className="land">
      <div className="land-sheet">
        <header className="land-topbar">
          <a className="land-brand" href="#top" aria-label={t("AdSurf トップへ")}>ADS<span className="land-lo">U</span>RF<sup>®</sup></a>
          <nav className="land-nav" aria-label={t("メインメニュー")}>
            <a href="#pricing">{t("料金")}</a>
            <a href="#gallery">{t("作例")}</a>
            <a href="#loop">{t("仕組み")}</a>
            <a href="#faq">FAQ</a>
          </nav>
          <LangSelect lang={lang} setLang={setLang} />
          {!signedIn && <Link to="/login" search={{ next: "/studio" }} className="land-login-link">{t("ログイン")}</Link>}
          <PrimaryCta signedIn={signedIn} className="land-btn" />
        </header>

        <main id="top">
          <div className="land-grid land-hero-grid">
            <div className="land-lcol">
              <div className="land-lmain land-dots">
                <span className="land-boxtag">{t("AI x メディア制作 // 日本語対応")}</span>
                <h1><span>{t("想像力が、")}</span><span className="land-fade">{t("作品になる。")}</span></h1>
                <p className="land-lead">{t("ノードをつないで、動画・画像・音声を生成。誰でも想像力を形造れる新時代のワークフロー。")}</p>
                <div>
                  <div className="land-cta">
                    <PrimaryCta signedIn={signedIn} className="land-btn land-lg" arrow />
                  </div>
                </div>
              </div>
              <div className="land-strip"><b>///</b>{t("世界中の人々に共有、販売。")}</div>
            </div>

            <div className="land-ccol">
              <NodeBoard />
            </div>

            <div className="land-rcol">
              <div className="land-tile"><span className="land-tag">/01</span><h3>{t("造る")}</h3><p>{t("ノードをつないで作品を造る")}</p></div>
              <div className="land-tile land-g"><span className="land-tag">/02</span><h3>{t("共有する")}</h3><p>{t("造り方を世界中に教える")}</p></div>
              <div className="land-tile"><span className="land-tag">/03</span><h3>{t("報酬を受け取る")}</h3><p>{t("共有した作品から報酬を受け取る")}</p></div>
              <Link to={signedIn ? "/studio" : "/login"} search={signedIn ? undefined : { next: "/studio" }} className="land-tile land-lime">
                <div><h3>{signedIn ? t("スタジオを開く") : t("はじめる")}</h3><p>{t("最初のワークフローを動かす")}</p></div>
                <ArrowUpRight aria-hidden="true" />
              </Link>
            </div>
          </div>

          <section id="pricing">
            <div className="land-sec-label land-tag">Pricing</div>
            <div className="land-grid land-two">
              <div className="land-cell">
                <h2>{t("使った分だけ。月額なしで始められます。")}</h2>
                <p className="land-lead">{t("よく使う方向けに、クレジットが割安になる月額プランもあります。あなたの使い方に合ったプランを選べます。")}</p>
                </div>
              <div className="land-cell">
                <div className="land-prow"><span className="land-ptag">/01 CREDIT</span><h3>{t("クレジット制")}</h3><p>{t("生成した分だけクレジットを消費します。クレジットパックから購入できます。")}</p></div>
                <div className="land-prow"><span className="land-ptag">/02 REFUND</span><h3>{t("失敗は返却")}</h3><p>{t("失敗が確定した生成のクレジットは返却されます。課金・返却は履歴と残高で確認できます。")}</p></div>
                <div className="land-prow"><span className="land-ptag">/03 PLAN</span><h3>{t("割安な月額プラン")}</h3><p>{t("毎月のクレジットと保存容量が付く月額プランも用意しています。")}</p></div>
                {signedIn
                  ? <Link to="/billing" className="land-btn land-ghost land-pricing-link">{t("料金の詳細を見る")} <ArrowRight size={16} aria-hidden="true" className="land-ar" /></Link>
                  : <Link to="/login" search={{ next: "/billing" }} className="land-btn land-ghost land-pricing-link">{t("料金の詳細を見る")} <ArrowRight size={16} aria-hidden="true" className="land-ar" /></Link>}
              </div>
            </div>
          </section>

          <section id="gallery">
            <div className="land-sec-label land-tag">Gallery</div>
            <div className="land-grid"><div className="land-cell"><h2>{t("あなたの想像力を形にしよう。")}</h2><p className="land-lead">{t("メディアの幅は無限大。")}</p></div></div>
            <div className="land-grid land-gallery">
              {EXAMPLES.map((v) => <GalleryCard key={v.src} {...v} />)}
            </div>
          </section>

          <section id="loop">
            <div className="land-sec-label land-tag">Loop</div>
            <div className="land-grid"><div className="land-cell"><h2>{t("造って、共有して、使われて、また次へ。")}</h2></div></div>
            <div className="land-grid land-steps">
              <div className="land-step"><span className="land-tag">/01 BUILD</span><h3>{t("造る")}</h3><p>{t("テキスト、画像、動画、音声のAIをノードでつないで作品を造る。コードは必要ありません。")}</p></div>
              <div className="land-step"><span className="land-tag">/02 PUBLISH</span><h3>{t("共有する")}</h3><p>{t("完成したワークフローを、リンクひとつで公開できます。")}</p></div>
              <div className="land-step"><span className="land-tag">/03 RUN</span><h3>{t("使われる")}</h3><p>{t("他の人があなたのワークフローを見られます。あなたの想像力の世界に引き込みましょう。")}</p></div>
              <div className="land-step land-lime"><span className="land-tag">/04 PAYOUT</span><h3>{t("受け取る")}</h3><p>{t("他の人があなたのワークフローを使うと、あなたに報酬が生まれます。")}</p></div>
            </div>
            <div className="land-strip"><b>///</b>{t("公開されたワークフローから勉強して、あなたの作品に。")}</div>
          </section>

          <section id="faq">
            <div className="land-sec-label land-tag">FAQ</div>
            <div className="land-grid land-two">
              <div className="land-cell"><h2>{t("はじめる前に。")}</h2></div>
              <div className="land-faq-list">
                {FAQS.map((f) => (
                  <details key={f.q}>
                    <summary>{t(f.q)}</summary>
                    <p>{t(f.a)}</p>
                  </details>
                ))}
              </div>
            </div>
          </section>

          <section id="join">
            <div className="land-grid"><div className="land-final">
              <span className="land-tag">Start</span>
              <h2>{t("最初の作品を、作ろう。")}</h2>
              <p>{t("世界中をあなたの想像力で魅了させましょう。")}</p>
              <PrimaryCta signedIn={signedIn} className="land-btn land-lg" arrow />
            </div></div>
          </section>
        </main>

        <footer className="land-footer">
          <span>ADSURF® © {new Date().getFullYear()}</span>
          <nav aria-label={t("フッター")}>
            <a href="#pricing">{t("料金")}</a>
            <a href="#gallery">{t("作例")}</a>
            {signedIn ? (
              <>
                <Link to="/legal/$page" params={{ page: "terms" }}>{t("利用規約")}</Link>
                <Link to="/legal/$page" params={{ page: "tokusho" }}>{t("特定商取引法に基づく表記")}</Link>
                <Link to="/legal/$page" params={{ page: "privacy" }}>{t("プライバシーポリシー")}</Link>
              </>
            ) : (
              <>
                <Link to="/login" search={{ next: "/legal/terms" }}>{t("利用規約")}</Link>
                <Link to="/login" search={{ next: "/legal/tokusho" }}>{t("特定商取引法に基づく表記")}</Link>
                <Link to="/login" search={{ next: "/legal/privacy" }}>{t("プライバシーポリシー")}</Link>
              </>
            )}
          </nav>
        </footer>
      </div>
    </div>
  );
}
