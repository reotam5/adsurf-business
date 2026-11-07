import { useEffect, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import { authClient } from "../auth";
import { toast } from "../toasts";
import "../landing.css";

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
  const content = <>{signedIn ? "スタジオを開く" : "はじめる"}{arrow && <ArrowRight size={18} aria-hidden="true" className="land-ar" />}</>;
  return signedIn
    ? <Link to="/studio" className={className}>{content}</Link>
    : <Link to="/login" search={{ next: "/studio" }} className={className}>{content}</Link>;
}

function GalleryCard({ src, poster, label, chain, desc, dur }: { src: string; poster: string; label: string; chain: string; desc: string; dur: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const toggle = () => {
    const v = ref.current;
    if (!v) return;
    if (v.paused) {
      void v.play().catch(() => toast("動画を再生できませんでした。もう一度お試しください。", true));
    } else { v.pause(); }
  };
  return (
    <div className="land-wf">
      <div className="land-thumb">
        <span className="land-boxtag">サンプル</span>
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
          onError={() => toast("動画を読み込めませんでした。ページを再読み込みしてください。", true)}
        />
        {!playing && <button type="button" className="land-lp" onClick={toggle} aria-label={`${label}を再生`} />}
        {!playing && <span className="land-dur">{dur}</span>}
      </div>
      <div className="land-info">
        <h3>{label}</h3>
        <div className="land-chain">{chain}</div>
        <p className="land-d">{desc}</p>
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
  return (
    <video
      src="/marketing-examples/marketing-demo.mp4"
      poster="/marketing-examples/marketing-demo.jpg"
      autoPlay
      muted
      loop
      playsInline
      preload="auto"
      aria-label="完成動画のサンプル"
    />
  );
}

function NodeBoard() {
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
            <header>TEXT / お題<span className="land-st">✓</span></header>
            <div className="land-gbody">新商品の紹介動画をつくりたい</div>
            <div className="land-prog" /><i className="land-port land-out" />
          </div>
          <div className={nodeClass("B")} data-id="B" style={{ ["--dur" as string]: `${NODE_DUR.B}ms` }}>
            <header>IMAGE / 素材<span className="land-st">✓</span></header>
            <div className="land-gbody">参照画像.jpg / 参考動画.mp4</div>
            <div className="land-prog" /><i className="land-port land-in" /><i className="land-port land-out" />
          </div>
          <div className={nodeClass("C")} data-id="C" style={{ ["--dur" as string]: `${NODE_DUR.C}ms` }}>
            <header>VIDEO / 映像<span className="land-st">✓</span></header>
            <div className="land-gbody">3カット、各5秒。BGMも付けて生成</div>
            <div className="land-prog" /><i className="land-port land-in" /><i className="land-port land-out" />
          </div>
          <div className={nodeClass("E")} data-id="E" style={{ ["--dur" as string]: `${NODE_DUR.E}ms` }}>
            <header>OUTPUT<span className="land-st">✓</span></header>
            <div className="land-gbody">完成動画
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
          <a className="land-brand" href="#top" aria-label="AdSurf トップへ">ADS<span className="land-lo">U</span>RF<sup>®</sup></a>
          <nav className="land-nav" aria-label="メインメニュー">
            <a href="#pricing">料金</a>
            <a href="#gallery">作例</a>
            <a href="#loop">仕組み</a>
            <a href="#faq">FAQ</a>
          </nav>
          <span className="land-pill"><i />AI VIDEO STUDIO</span>
          {!signedIn && <Link to="/login" search={{ next: "/studio" }} className="land-login-link">ログイン</Link>}
          <PrimaryCta signedIn={signedIn} className="land-btn" />
        </header>

        <main id="top">
          <div className="land-grid land-hero-grid">
            <div className="land-lcol">
              <div className="land-lmain land-dots">
                <span className="land-boxtag">AI x メディア制作 // 日本語対応</span>
                <h1><span>想像力が、</span><span className="land-fade">作品になる。</span></h1>
                <p className="land-lead">ノードをつないで、動画・画像・音声を生成。誰でも想像力を形造れる新時代のワークフロー。</p>
                <div>
                  <div className="land-cta">
                    <PrimaryCta signedIn={signedIn} className="land-btn land-lg" arrow />
                  </div>
                </div>
              </div>
              <div className="land-strip"><b>///</b>世界中の人々に共有、販売。</div>
            </div>

            <div className="land-ccol">
              <NodeBoard />
            </div>

            <div className="land-rcol">
              <div className="land-tile"><span className="land-tag">/01</span><h3>造る</h3><p>ノードをつないで作品を造る</p></div>
              <div className="land-tile land-g"><span className="land-tag">/02</span><h3>共有する</h3><p>造り方を世界中に教える</p></div>
              <div className="land-tile"><span className="land-tag">/03</span><h3>受け取る</h3><p>共有した作品から報酬を受け取る</p></div>
              <Link to={signedIn ? "/studio" : "/login"} search={signedIn ? undefined : { next: "/studio" }} className="land-tile land-lime">
                <div><h3>{signedIn ? "スタジオを開く" : "はじめる"}</h3><p>最初のワークフローを動かす</p></div>
                <ArrowUpRight aria-hidden="true" />
              </Link>
            </div>
          </div>

          <section id="pricing">
            <div className="land-sec-label land-tag">Pricing</div>
            <div className="land-grid land-two">
              <div className="land-cell">
                <h2>使った分だけ。月額なしで始められます。</h2>
                <p className="land-lead">よく使う方向けに、クレジットが割安になる月額プランもあります。あなたの使い方に合ったプランを選べます。</p>
                </div>
              <div className="land-cell">
                <div className="land-prow"><span className="land-ptag">/01 CREDIT</span><h3>クレジット制</h3><p>生成した分だけクレジットを消費します。クレジットパックから購入できます。</p></div>
                <div className="land-prow"><span className="land-ptag">/02 REFUND</span><h3>失敗は返却</h3><p>失敗が確定した生成のクレジットは返却されます。課金・返却は履歴と残高で確認できます。</p></div>
                <div className="land-prow"><span className="land-ptag">/03 PLAN</span><h3>割安な月額プラン</h3><p>毎月のクレジットと保存容量が付く月額プランも用意しています。</p></div>
                {signedIn
                  ? <Link to="/billing" className="land-btn land-ghost land-pricing-link">料金の詳細を見る <ArrowRight size={16} aria-hidden="true" className="land-ar" /></Link>
                  : <Link to="/login" search={{ next: "/billing" }} className="land-btn land-ghost land-pricing-link">料金の詳細を見る <ArrowRight size={16} aria-hidden="true" className="land-ar" /></Link>}
              </div>
            </div>
          </section>

          <section id="gallery">
            <div className="land-sec-label land-tag">Gallery</div>
            <div className="land-grid"><div className="land-cell"><h2>あなたの想像力を形にしよう。</h2><p className="land-lead">メディアの幅は無限大。</p></div></div>
            <div className="land-grid land-gallery">
              {EXAMPLES.map((v) => <GalleryCard key={v.src} {...v} />)}
            </div>
          </section>

          <section id="loop">
            <div className="land-sec-label land-tag">Loop</div>
            <div className="land-grid"><div className="land-cell"><h2>造って、共有して、使われて、また次へ。</h2></div></div>
            <div className="land-grid land-steps">
              <div className="land-step"><span className="land-tag">/01 BUILD</span><h3>造る</h3><p>テキスト、画像、動画、音声のAIをノードでつないで作品を造る。コードは必要ありません。</p></div>
              <div className="land-step"><span className="land-tag">/02 PUBLISH</span><h3>共有する</h3><p>完成したワークフローを、リンクひとつで公開できます。</p></div>
              <div className="land-step"><span className="land-tag">/03 RUN</span><h3>使われる</h3><p>他の人があなたのワークフローを見られます。あなたの想像力の世界に引き込みましょう。</p></div>
              <div className="land-step land-lime"><span className="land-tag">/04 PAYOUT</span><h3>受け取る</h3><p>他の人があなたのワークフローを使うと、あなたに報酬が生まれます。</p></div>
            </div>
            <div className="land-strip"><b>///</b>公開されたワークフローから勉強して、あなたの作品に。</div>
          </section>

          <section id="faq">
            <div className="land-sec-label land-tag">FAQ</div>
            <div className="land-grid land-two">
              <div className="land-cell"><h2>はじめる前に。</h2></div>
              <div className="land-faq-list">
                {FAQS.map((f) => (
                  <details key={f.q}>
                    <summary>{f.q}</summary>
                    <p>{f.a}</p>
                  </details>
                ))}
              </div>
            </div>
          </section>

          <section id="join">
            <div className="land-grid"><div className="land-final">
              <span className="land-tag">Start</span>
              <h2>最初の作品を、作ろう。</h2>
              <p>世界中をあなたの想像力で魅了させましょう。</p>
              <PrimaryCta signedIn={signedIn} className="land-btn land-lg" arrow />
            </div></div>
          </section>
        </main>

        <footer className="land-footer">
          <span>ADSURF® © {new Date().getFullYear()}</span>
          <nav aria-label="フッター">
            <a href="#pricing">料金</a>
            <a href="#gallery">作例</a>
            {signedIn ? (
              <>
                <Link to="/legal/$page" params={{ page: "terms" }}>利用規約</Link>
                <Link to="/legal/$page" params={{ page: "tokusho" }}>特定商取引法に基づく表記</Link>
                <Link to="/legal/$page" params={{ page: "privacy" }}>プライバシーポリシー</Link>
              </>
            ) : (
              <>
                <Link to="/login" search={{ next: "/legal/terms" }}>利用規約</Link>
                <Link to="/login" search={{ next: "/legal/tokusho" }}>特定商取引法に基づく表記</Link>
                <Link to="/login" search={{ next: "/legal/privacy" }}>プライバシーポリシー</Link>
              </>
            )}
          </nav>
        </footer>
      </div>
    </div>
  );
}
