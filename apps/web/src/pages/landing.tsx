import { Link } from "@tanstack/react-router";
import { authClient } from "../auth";
import "../landing.css";

const EXAMPLES = [
  { src: "/marketing-examples/marketing-demo.mp4", poster: "/marketing-examples/marketing-demo.jpg", label: "商品デモ" },
  { src: "/marketing-examples/marketing-product.mp4", poster: "/marketing-examples/marketing-product.jpg", label: "ビューティー" },
  { src: "/marketing-examples/marketing-ugc.mp4", poster: "/marketing-examples/marketing-ugc.jpg", label: "UGC" },
];

function CanvasMock() {
  const H = 34;
  const nodes = [
    { x: 16, y: 18, w: 116, label: "ブリーフ", dot: "#f4b8c9" },
    { x: 16, y: 96, w: 116, label: "参考素材", dot: "#f6dd8a" },
    { x: 206, y: 57, w: 150, label: "ストーリーボード", dot: "#b9c9f2" },
    { x: 426, y: 57, w: 96, label: "動き", dot: "#b5e3c8" },
  ];
  const edge = (x1: number, y1: number, x2: number, y2: number) =>
    `M ${x1} ${y1} C ${x1 + 45} ${y1}, ${x2 - 45} ${y2}, ${x2} ${y2}`;
  return (
    <svg className="land-canvas" viewBox="0 0 700 160" role="img" aria-label="ノードキャンバス: ブリーフと参考素材からストーリーボード、動き、動画出力へつながる">
      <path d={edge(132, 35, 206, 74)} className="land-edge" />
      <path d={edge(132, 113, 206, 74)} className="land-edge" />
      <path d={edge(356, 74, 426, 74)} className="land-edge" />
      <path d={edge(522, 74, 596, 74)} className="land-edge" />
      {nodes.map((n) => (
        <g key={n.label}>
          <rect x={n.x} y={n.y} width={n.w} height={H} rx="10" className="land-node" />
          <circle cx={n.x + 15} cy={n.y + H / 2} r="4.5" fill={n.dot} stroke="#191614" strokeWidth="1.2" />
          <text x={n.x + 27} y={n.y + H / 2 + 4} className="land-node-text">{n.label}</text>
        </g>
      ))}
      <g>
        <rect x="596" y="20" width="88" height="108" rx="12" className="land-node" />
        <rect x="604" y="28" width="72" height="46" rx="7" fill="url(#landvid)" />
        <circle cx="640" cy="51" r="10" fill="rgba(255,255,255,.92)" />
        <path d="M637 46.5v9l8-4.5z" fill="#191614" />
        <text x="604" y="91" className="land-node-text">動画出力</text>
        <text x="604" y="107" className="land-node-sub">0:08 - 1080p</text>
        <text x="604" y="122" className="land-node-sub">ready</text>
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
          <h1>動画をつくる。<br />レシピをシェアする。</h1>
          <p className="land-sub">AdSurfはノードベースのAI動画スタジオ。キャンバスでブロックをつなげて動画を生成し、その手順をワークフローとしてそのまま公開できます。</p>
          <div className="land-ctas">
            <PrimaryCta signedIn={signedIn} className="land-pill land-pill-grad" />
            <a href="#examples" className="land-pill land-pill-line">つくれるものを見る</a>
          </div>
        </div>
        <div className="land-hero-visual">
          <div className="land-canvas-frame">
            <div className="land-canvas-title"><span className="land-dot" />workflow: product-teaser.flow</div>
            <CanvasMock />
          </div>
        </div>
      </section>

      <section className="land-panel land-bento" id="features">
        <div className="land-cell">
          <MiniGraph />
          <h3>キャンバスで組み立てる</h3>
          <p>ブリーフ、参考素材、動き。ブロックをつなげるだけで、その手順がそのままワークフローになります。</p>
        </div>
        <div className="land-cell">
          <div className="land-wfcard">
            <span className="land-wfcard-name">store-intro.flow</span>
            <span className="land-wfcard-meta">6 nodes - video out</span>
            <span className="land-pill land-pill-line land-pill-xs">複製する</span>
          </div>
          <h3>ワークフローを共有する</h3>
          <p>つくった手順はそのまま公開。ほかの人はコピーして、自分の素材で動画をつくれます。</p>
        </div>
        <div className="land-cell">
          <div className="land-wfcard">
            <span className="land-wfcard-name">launch-clip.flow</span>
            <span className="land-wfcard-meta">by クリエイター</span>
            <span className="land-tag">有料ワークフロー</span>
          </div>
          <h3>マーケットプレイス</h3>
          <p>クリエイターはワークフローを販売できます。買った人はレシピ全体を手に入れられます。</p>
        </div>
      </section>

      <section className="land-panel land-steps" id="how">
        <div className="land-step"><span className="land-stepnum">01</span><h3>ノードをつなぐ</h3><p>ブリーフ、参考素材、スタイル、動き。ブロックを並べてつなぐだけ。</p></div>
        <div className="land-step"><span className="land-stepnum">02</span><h3>生成する</h3><p>キャンバスが各ブロックを実行して、動画をつくります。</p></div>
        <div className="land-step"><span className="land-stepnum">03</span><h3>公開する</h3><p>ワークフローをシェア。ほかの人がコピー、または購入できます。</p></div>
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
        <h2>さあ、レシピをつくろう。</h2>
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
