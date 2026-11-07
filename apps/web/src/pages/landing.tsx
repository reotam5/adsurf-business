import { Link } from "@tanstack/react-router";
import { authClient } from "../auth";
import "../landing.css";

const EXAMPLES = [
  { src: "/marketing-examples/marketing-demo.mp4", poster: "/marketing-examples/marketing-demo.jpg", label: "商品デモ" },
  { src: "/marketing-examples/marketing-product.mp4", poster: "/marketing-examples/marketing-product.jpg", label: "ビューティー" },
  { src: "/marketing-examples/marketing-ugc.mp4", poster: "/marketing-examples/marketing-ugc.jpg", label: "UGC" },
];

function CanvasMock() {
  const H = 44;
  const nodes = [
    { x: 16, y: 24, w: 116, label: "ブリーフ", dot: "#f4b8c9" },
    { x: 16, y: 118, w: 116, label: "参考素材", dot: "#f6dd8a" },
    { x: 206, y: 71, w: 150, label: "ストーリーボード", dot: "#b9c9f2" },
    { x: 426, y: 71, w: 96, label: "動き", dot: "#b5e3c8" },
  ];
  const edge = (x1: number, y1: number, x2: number, y2: number) =>
    `M ${x1} ${y1} C ${x1 + 45} ${y1}, ${x2 - 45} ${y2}, ${x2} ${y2}`;
  return (
    <svg className="land-canvas" viewBox="0 0 700 176" role="img" aria-label="ノードキャンバス: ブリーフと参考素材からストーリーボード、動き、動画出力へつながる">
      <path d={edge(132, 46, 206, 93)} className="land-edge" />
      <path d={edge(132, 140, 206, 93)} className="land-edge" />
      <path d={edge(356, 93, 426, 93)} className="land-edge" />
      <path d={edge(522, 93, 596, 93)} className="land-edge" />
      {nodes.map((n) => (
        <g key={n.label}>
          <rect x={n.x} y={n.y} width={n.w} height={H} rx="12" className="land-node" />
          <circle cx={n.x + 17} cy={n.y + H / 2} r="5.5" fill={n.dot} stroke="#191614" strokeWidth="1.2" />
          <text x={n.x + 31} y={n.y + H / 2 + 5} className="land-node-text">{n.label}</text>
        </g>
      ))}
      <g>
        <rect x="596" y="28" width="88" height="120" rx="12" className="land-node" />
        <rect x="604" y="36" width="72" height="50" rx="7" fill="url(#landvid)" />
        <circle cx="640" cy="61" r="10" fill="rgba(255,255,255,.92)" />
        <path d="M637 56.5v9l8-4.5z" fill="#191614" />
        <text x="604" y="103" className="land-node-text">動画出力</text>
        <text x="604" y="120" className="land-node-sub">0:08 - 1080p</text>
        <text x="604" y="135" className="land-node-sub">ready</text>
      </g>
      <defs>
        <linearGradient id="landvid" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffd9c4" /><stop offset=".5" stopColor="#f4a8c4" /><stop offset="1" stopColor="#9fc2ef" />
        </linearGradient>
      </defs>
    </svg>
  );
}

function MiniGraph() {
  return (
    <svg viewBox="0 0 200 92" className="land-minigraph" aria-hidden="true">
      <path d="M42 26 C 70 26, 74 46, 100 46" className="land-edge" />
      <path d="M42 70 C 70 70, 74 46, 100 46" className="land-edge" />
      <path d="M134 46 C 150 46, 152 46, 160 46" className="land-edge" />
      <rect x="8" y="14" width="36" height="24" rx="8" className="land-node" />
      <rect x="8" y="58" width="36" height="24" rx="8" className="land-node" />
      <rect x="100" y="34" width="36" height="24" rx="8" className="land-node" />
      <rect x="160" y="34" width="32" height="24" rx="8" fill="url(#landvid)" stroke="#191614" strokeWidth="1.4" />
    </svg>
  );
}

function PrimaryCta({ signedIn, className }: { signedIn: boolean; className: string }) {
  return signedIn
    ? <Link to="/studio" className={className}>スタジオを開く</Link>
    : <Link to="/login" search={{ next: "/studio" }} className={className}>はじめる</Link>;
}

export function LandingPage() {
  const session = authClient.useSession();
  const signedIn = Boolean(session.data?.user);

  return (
    <div className="land">
      <nav className="land-nav">
        <span className="land-wordmark">AdSurf</span>
        <span className="land-navlinks">
          <a href="#features">特徴</a>
          <a href="#examples">つくれるもの</a>
          <a href="#how">使い方</a>
        </span>
        {!signedIn && <Link to="/login" search={{ next: "/studio" }} className="land-login">ログイン</Link>}
        <PrimaryCta signedIn={signedIn} className="land-pill land-pill-dark" />
      </nav>

      <section className="land-panel land-hero">
        <div className="land-hero-copy">
          <p className="land-eyebrow">ノードベース AI 動画スタジオ</p>
          <h1>
            <span className="u">動画を</span><span className="u">つくる。</span><br />
            <span className="u">レシピを</span><span className="u">シェアする。</span>
          </h1>
          <p className="land-soon-row"><span className="land-soon">レシピの共有・販売は近日公開</span></p>
          <p className="land-sub">AdSurfはノードベースのAI動画スタジオ。キャンバスでブロックをつなげて動画を生成します。ワークフローの公開・販売機能は近日追加予定です。</p>
          <div className="land-ctas">
            <PrimaryCta signedIn={signedIn} className="land-pill land-pill-grad" />
            <a href="#examples" className="land-pill land-pill-line">つくれるものを見る</a>
          </div>
        </div>
        <div className="land-hero-visual">
          <div className="land-canvas-frame">
            <div className="land-canvas-title"><span className="land-dot" />workflow: product-teaser.flow</div>
            <CanvasMock />
            <div className="land-outcard">
              <video
                src="/marketing-examples/marketing-demo.mp4"
                poster="/marketing-examples/marketing-demo.jpg"
                autoPlay
                muted
                loop
                playsInline
              />
              <div className="land-outcard-meta">
                <span className="land-outcard-name">動画出力</span>
                <span className="land-outcard-sub">product-teaser.mp4 - 0:12 - 1080p</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="land-panel land-bento" id="features">
        <div className="land-cell">
          <MiniGraph />
          <h3>キャンバスで組み立てる<span className="land-badge land-badge-live">いま使える</span></h3>
          <p>ブリーフ、参考素材、動き。ブロックをつなげるだけで、その手順がそのままワークフローになります。</p>
        </div>
        <div className="land-cell">
          <div className="land-wfcard">
            <span className="land-wfcard-name">store-intro.flow</span>
            <span className="land-wfcard-meta">6 nodes - video out</span>
            <span className="land-pill land-pill-line land-pill-xs">複製する</span>
          </div>
          <h3>ワークフローを共有する<span className="land-badge">近日公開</span></h3>
          <p>つくった手順を公開し、ほかの人がコピーして使える共有機能を準備中です。</p>
        </div>
        <div className="land-cell">
          <div className="land-wfcard">
            <span className="land-wfcard-name">launch-clip.flow</span>
            <span className="land-wfcard-meta">by クリエイター</span>
            <span className="land-tag">有料ワークフロー</span>
          </div>
          <h3>マーケットプレイス<span className="land-badge">近日公開</span></h3>
          <p>クリエイターがワークフローを販売できるマーケットプレイスを準備中です。</p>
        </div>
      </section>

      <section className="land-panel land-steps" id="how">
        <div className="land-step"><span className="land-stepnum">01</span><h3>ノードをつなぐ</h3><p>ブリーフ、参考素材、スタイル、動き。ブロックを並べてつなぐだけ。</p></div>
        <div className="land-step"><span className="land-stepnum">02</span><h3>生成する</h3><p>キャンバスが各ブロックを実行して、動画をつくります。</p></div>
        <div className="land-step"><span className="land-stepnum">03</span><h3>公開する<span className="land-badge">近日公開</span></h3><p>ワークフローの公開・購入機能は近日対応予定。まずは自分のレシピづくりから。</p></div>
      </section>

      <section className="land-showcase" id="examples">
        <div className="land-showcase-head"><h2>つくれるもの</h2><span className="land-asterisk" aria-hidden="true">*</span></div>
        <div className="land-vids">
          {EXAMPLES.map((v) => (
            <figure key={v.src} className="land-video">
              <video src={v.src} poster={v.poster} controls preload="none" playsInline />
              <figcaption>{v.label}</figcaption>
            </figure>
          ))}
        </div>
        <p className="land-cap">AIで生成した動画のサンプルです。</p>
      </section>

      <section className="land-panel land-cta">
        <h2><span className="u">さあ、</span><span className="u">レシピを</span><span className="u">つくろう。</span></h2>
        <PrimaryCta signedIn={signedIn} className="land-pill land-pill-grad" />
      </section>

      <footer className="land-foot">
        <span className="land-wordmark">AdSurf</span>
        <span className="land-foot-note">© 2026 AdSurf</span>
        {!signedIn && <Link to="/login" search={{ next: "/studio" }}>ログイン</Link>}
      </footer>
    </div>
  );
}
