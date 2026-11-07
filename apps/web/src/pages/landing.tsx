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
  { q: "プログラミングの知識は必要ですか?", a: "必要ありません。ブリーフや参考素材をノードとしてつなぐだけで、動画をつくる手順を組み立てられます。" },
  { q: "ログインしていない人には共有リンクはどう見えますか?", a: "共有リンクを開くと、ワークフローの中身はぼかして表示されます。ログインすると、ぼかしなしで中身を見られます。" },
  { q: "生成に失敗したらクレジットはどうなりますか?", a: "サーバー側で失敗が確定した生成は、使用したクレジットを全額返却します。" },
  { q: "生成した動画はいつまで保存されますか?", a: "無料・クレジットのみのご利用では、新しく生成した素材の利用期限は取得から30日です。月額プランはプランの保存容量の範囲で保存されます。ワークフロー自体に利用期限はありません。" },
  { q: "ワークフローを販売できますか?", a: "ワークフローの公開・共有リンクは使えます。販売・報酬の受け取り機能は現在準備中です。" },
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
    <>
      <video
        ref={ref}
        src="/marketing-examples/marketing-demo.mp4"
        poster="/marketing-examples/marketing-demo.jpg"
        preload="none"
        playsInline
        controls={playing}
        onClick={toggle}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onError={() => toast("動画を読み込めませんでした。ページを再読み込みしてください。", true)}
      />
      {!playing && <button type="button" className="land-shot-play" onClick={toggle} aria-label="完成動画のサンプルを再生" />}
    </>
  );
}

function NodeBoard({ registerRun }: { registerRun: (fn: () => void) => void }) {
  const boardRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [status, setStatus] = useState<Record<string, NodeStatus>>({ A: "idle", B: "idle", C: "idle", E: "idle" });
  const [running, setRunning] = useState(false);
  const [hasRun, setHasRun] = useState(false);
  const runningRef = useRef(false);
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

    const cleanups: (() => void)[] = [];
    Object.keys(nodes).forEach((k) => {
      const n = nodes[k], h = n.querySelector<HTMLElement>("header");
      if (!h) return;
      const onDown = (e: PointerEvent) => {
        if (e.button && e.button !== 0) return;
        try { h.setPointerCapture(e.pointerId); } catch { /* noop */ }
        const sx = e.clientX, sy = e.clientY, ox = n.offsetLeft, oy = n.offsetTop;
        n.classList.add("land-drag");
        const mv = (ev: PointerEvent) => {
          const nx = Math.min(Math.max(0, ox + ev.clientX - sx), board.clientWidth - n.offsetWidth);
          const ny = Math.min(Math.max(0, oy + ev.clientY - sy), board.clientHeight - n.offsetHeight);
          n.style.left = nx + "px"; n.style.top = ny + "px"; movedRef.current = true; draw();
        };
        const up = () => {
          h.removeEventListener("pointermove", mv); h.removeEventListener("pointerup", up); h.removeEventListener("pointercancel", up);
          n.classList.remove("land-drag");
        };
        h.addEventListener("pointermove", mv); h.addEventListener("pointerup", up); h.addEventListener("pointercancel", up);
      };
      h.addEventListener("pointerdown", onDown);
      cleanups.push(() => h.removeEventListener("pointerdown", onDown));
    });
    return () => { ro.disconnect(); cleanups.forEach((c) => c()); paths.forEach((p) => p.remove()); };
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

  const run = async () => {
    if (runningRef.current) return;
    runningRef.current = true;
    setRunning(true);
    setStatus({ A: "idle", B: "idle", C: "idle", E: "idle" });
    pathsRef.current.forEach((p) => p.classList.remove("land-live"));
    for (let i = 0; i < NODE_IDS.length; i++) {
      const id = NODE_IDS[i];
      setStatus((s) => ({ ...s, [id]: "running" }));
      await wait(NODE_DUR[id]);
      setStatus((s) => ({ ...s, [id]: "done" }));
      if (i < NODE_EDGES.length) await pulse(i);
    }
    runningRef.current = false;
    setRunning(false);
    setHasRun(true);
  };
  const reset = () => {
    if (runningRef.current) return;
    setStatus({ A: "idle", B: "idle", C: "idle", E: "idle" });
    pathsRef.current.forEach((p) => p.classList.remove("land-live"));
    setHasRun(false);
  };
  useEffect(() => { registerRun(() => { void run(); }); });

  const nodeClass = (id: string) =>
    "land-gnode" + (status[id] === "running" ? " land-running" : status[id] === "done" ? " land-done" : "");

  return (
    <>
      <div className="land-stage land-dots" id="board">
        <div className="land-stbar">
          <button className="land-btn" type="button" onClick={() => void run()} disabled={running}>
            {running ? "実行中..." : hasRun ? "↻ もう一度実行" : "▶ 実行"}
          </button>
          <button className="land-btn land-ghost" type="button" onClick={reset} disabled={running}>リセット</button>
          <span className="land-tag">ヘッダーをドラッグ</span>
        </div>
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
                {status.E === "done" ? <OutVideo /> : <span>実行すると、ここに出力</span>}
              </div>
            </div>
            <div className="land-prog" /><i className="land-port land-in" />
          </div>
        </div>
      </div>
      <div className="land-metric">
        <div className="land-mk"><i /><i /><i /><span className="land-tag">···</span></div>
        <div className="land-num">01<ArrowRight aria-hidden="true" />03</div>
        <div className="land-tag">ONE CONNECTED WORKFLOW</div>
        <div className="land-track" />
        <div className="land-stages"><span>INPUT</span><span>GENERATE</span><span>OUTPUT</span></div>
      </div>
    </>
  );
}

export function LandingPage() {
  const session = authClient.useSession();
  const signedIn = Boolean(session.data?.user);
  const boardRunRef = useRef<(() => void) | null>(null);
  const [shareIn, setShareIn] = useState(false);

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

  const playDemo = () => {
    const st = document.getElementById("board");
    const fast = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    st?.scrollIntoView({ behavior: fast ? "auto" : "smooth", block: "center" });
    boardRunRef.current?.();
  };

  return (
    <div className="land">
      <div className="land-sheet">
        <header className="land-topbar">
          <a className="land-brand" href="#top" aria-label="AdSurf トップへ">ADS<span className="land-lo">U</span>RF<sup>®</sup></a>
          <nav className="land-nav" aria-label="メインメニュー">
            <a href="#loop">仕組み</a>
            <a href="#share">共有</a>
            <a href="#gallery">作例</a>
            <a href="#pricing">料金</a>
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
                <span className="land-boxtag">NODE x WORKFLOW // 日本語対応</span>
                <h1><span>つくり方が、</span><span className="land-fade">作品になる。</span></h1>
                <p className="land-lead">ノードをつないで、動画・画像・音声を生成。つなぎ方ごと公開すれば、リンクひとつで共有できます。</p>
                <div>
                  <div className="land-cta">
                    <PrimaryCta signedIn={signedIn} className="land-btn land-lg" arrow />
                    <button className="land-btn land-sq" type="button" onClick={playDemo} aria-label="ノード図を実行して見る">
                      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4l13 8-13 8z" /></svg>
                    </button>
                  </div>
                  <p className="land-note">クレジット制。失敗が確定した生成のクレジットは全額返却します。</p>
                </div>
              </div>
              <div className="land-strip"><b>///</b>つくり方ごと、渡せる。</div>
            </div>

            <div className="land-ccol">
              <NodeBoard registerRun={(fn) => { boardRunRef.current = fn; }} />
            </div>

            <div className="land-rcol">
              <div className="land-tile"><span className="land-tag">/01</span><h3>つなぐ</h3><p>ノードでAIをつなぐ</p></div>
              <div className="land-tile land-g"><span className="land-tag">/02</span><h3>公開する</h3><p>リンクひとつで共有</p></div>
              <div className="land-tile"><span className="land-tag">/03</span><h3>受け取る</h3><p>販売・報酬は準備中</p></div>
              <Link to={signedIn ? "/studio" : "/login"} search={signedIn ? undefined : { next: "/studio" }} className="land-tile land-lime">
                <div><h3>{signedIn ? "スタジオを開く" : "はじめる"}</h3><p>最初のワークフローを動かす</p></div>
                <ArrowUpRight aria-hidden="true" />
              </Link>
            </div>
          </div>

          <section id="loop">
            <div className="land-sec-label land-tag">Loop</div>
            <div className="land-grid"><div className="land-cell"><h2>作って、渡して、使われて、また次へ。</h2></div></div>
            <div className="land-grid land-steps">
              <div className="land-step"><span className="land-tag">/01 BUILD</span><h3>つなぐ</h3><p>テキスト、画像、動画、音声のAIをノードでつなぎます。コードは書きません。</p></div>
              <div className="land-step"><span className="land-tag">/02 PUBLISH</span><h3>公開する</h3><p>完成したワークフローを、リンクひとつで公開できます。</p></div>
              <div className="land-step"><span className="land-tag">/03 RUN</span><h3>使われる</h3><p>他の人が共有リンクを開き、ワークフローを見られます。ログインすると中身を開けます。</p></div>
              <div className="land-step land-lime"><span className="land-tag">/04 PAYOUT</span><h3>受け取る</h3><p>ワークフローの販売と報酬の受け取りは、現在準備中です。</p></div>
            </div>
            <div className="land-strip"><b>///</b>公開された作り方を開いて、また次の作品へ。</div>
          </section>

          <section id="share">
            <div className="land-sec-label land-tag">Share</div>
            <div className="land-grid land-two">
              <div className="land-cell">
                <h2>リンクを開くと、作り方が見える。</h2>
                <p className="land-lead">作品だけでなく、つないだノードごと共有できます。ログインしていない人にはぼかして表示され、ログインすると中身を開けます。</p>
                <div className="land-seg" role="group" aria-label="表示の切り替え">
                  <button type="button" aria-pressed={!shareIn} onClick={() => setShareIn(false)}>ログイン前</button>
                  <button type="button" aria-pressed={shareIn} onClick={() => setShareIn(true)}>ログイン後</button>
                </div>
              </div>
              <div className={"land-sharecard" + (shareIn ? " land-is-in" : "")}>
                <div>
                  <div className="land-tag">サンプルのワークフロー</div>
                  <div className="land-sc-title">新商品の紹介動画</div>
                </div>
                <div className="land-sc-nodes">
                  <div className="land-sc-list">
                    <div className="land-sc-row"><span className="land-ty">TEXT</span><b>お題</b><span>新商品の紹介動画をつくりたい</span></div>
                    <div className="land-sc-row"><span className="land-ty">IMAGE</span><b>素材</b><span>参照画像.jpg / 参考動画.mp4</span></div>
                    <div className="land-sc-row"><span className="land-ty">VIDEO</span><b>映像</b><span>3カット、各5秒</span></div>
                    <div className="land-sc-row"><span className="land-ty">AUDIO</span><b>BGM</b><span>静かなピアノ</span></div>
                    <div className="land-sc-row"><span className="land-ty">EDIT</span><b>結合</b><span>カットをつないで書き出し</span></div>
                  </div>
                  <div className="land-sc-lock"><span>ログインすると、ノードの中身が見られます</span></div>
                </div>
                {shareIn
                  ? <Link to={signedIn ? "/studio" : "/login"} search={signedIn ? undefined : { next: "/studio" }} className="land-btn">スタジオでつくってみる <ArrowRight size={16} aria-hidden="true" className="land-ar" /></Link>
                  : <Link to="/login" search={{ next: "/studio" }} className="land-btn">ログインして中身を見る <ArrowRight size={16} aria-hidden="true" className="land-ar" /></Link>}
              </div>
            </div>
          </section>

          <section id="gallery">
            <div className="land-sec-label land-tag">Gallery</div>
            <div className="land-grid"><div className="land-cell"><h2>こんな動画が、作れる。</h2><p className="land-lead">AdSurfで生成したサンプルです。</p></div></div>
            <div className="land-grid land-gallery">
              {EXAMPLES.map((v) => <GalleryCard key={v.src} {...v} />)}
            </div>
          </section>

          <section id="pricing">
            <div className="land-sec-label land-tag">Pricing</div>
            <div className="land-grid land-two">
              <div className="land-cell">
                <h2>使った分だけ。失敗は返却。</h2>
                <p className="land-lead">生成した分だけクレジットを消費します。サーバー側で失敗が確定した生成は、使用したクレジットを全額返却します。よく使う方向けに、クレジットが割安になる月額プランもあります。</p>
                <span className="land-credit">1 クレジット = 7円</span>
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
              <h2>最初のノードを、置こう。</h2>
              <p>クレジット制。失敗が確定した生成のクレジットは全額返却します。</p>
              <PrimaryCta signedIn={signedIn} className="land-btn land-lg" arrow />
            </div></div>
          </section>
        </main>

        <footer className="land-footer">
          <span>ADSURF® © {new Date().getFullYear()}</span>
          <nav aria-label="フッター">
            <a href="#gallery">作例</a>
            <a href="#share">共有</a>
            <a href="#pricing">料金</a>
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
