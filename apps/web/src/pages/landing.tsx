import { Link } from "@tanstack/react-router";
import { authClient } from "../auth";
import "../landing.css";

const EXAMPLES = [
  { src: "/marketing-examples/marketing-demo.mp4", poster: "/marketing-examples/marketing-demo.jpg", label: "マーケティング動画", dur: "0:05" },
  { src: "/marketing-examples/marketing-product.mp4", poster: "/marketing-examples/marketing-product.jpg", label: "商品紹介", dur: "0:08" },
  { src: "/marketing-examples/marketing-ugc.mp4", poster: "/marketing-examples/marketing-ugc.jpg", label: "UGC風ショート", dur: "0:12" },
];

function PrimaryCta({ signedIn, className }: { signedIn: boolean; className: string }) {
  return signedIn
    ? <Link to="/studio" className={className}>スタジオを開く</Link>
    : <Link to="/login" search={{ next: "/studio" }} className={className}>はじめる</Link>;
}

function FlowChip() {
  return (
    <div className="land-flowchip" aria-hidden="true">
      <span className="land-flownode">ブリーフ</span>
      <span className="land-flowedge" />
      <span className="land-flownode">ボード</span>
      <span className="land-flowedge" />
      <span className="land-flownode">動き</span>
      <span className="land-flowedge" />
      <span className="land-flownode land-flownode-out">出力</span>
    </div>
  );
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
        <span className="land-nav-actions">
          {!signedIn && <Link to="/login" search={{ next: "/studio" }} className="land-login">ログイン</Link>}
          <PrimaryCta signedIn={signedIn} className="land-btn land-btn-dark" />
        </span>
      </nav>

      <header className="land-panel land-hero">
        <div className="land-hero-head">
          <p className="land-eyebrow"><span className="land-eyebrow-dot" />ノードベース AI 動画スタジオ</p>
          <h1>
            <span className="u">動画を</span><span className="u">つくる。</span><br />
            <span className="u">レシピを</span><span className="u">シェアする。</span>
          </h1>
        </div>
        <div className="land-hero-body">
          <div className="land-hero-copy">
            <p className="land-sub">ブリーフや参考素材をブロックとしてつなぎ、動画をつくる手順をひとつのキャンバスで組み立てるAIスタジオです。ワークフローの共有・販売機能は開発予定です。</p>
            <div className="land-ctas">
              <PrimaryCta signedIn={signedIn} className="land-btn land-btn-grad" />
              <a href="#examples" className="land-textlink">つくれるものを見る<span aria-hidden="true"> →</span></a>
            </div>
          </div>
          <div className="land-hero-visual">
            <video
              src="/marketing-examples/marketing-product.mp4"
              poster="/marketing-examples/marketing-product.jpg"
              autoPlay
              muted
              loop
              playsInline
            />
            <FlowChip />
            <span className="land-vidchip">AI生成サンプル · 0:08</span>
          </div>
        </div>
      </header>

      <section className="land-showcase" id="examples">
        <div className="land-sechead">
          <h2>つくれるもの</h2>
          <p>AdSurfで生成した動画のサンプルです。</p>
        </div>
        <div className="land-vids">
          {EXAMPLES.map((v) => (
            <figure key={v.src} className="land-vid">
              <video src={v.src} poster={v.poster} controls preload="none" playsInline />
              <figcaption><span>{v.label}</span><span className="land-dur">{v.dur}</span></figcaption>
            </figure>
          ))}
        </div>
      </section>

      <section className="land-panel land-features" id="features">
        <div className="land-cell">
          <svg className="land-glyph" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="5" cy="6" r="2.6" /><circle cx="5" cy="18" r="2.6" /><circle cx="19" cy="12" r="2.6" />
            <path d="M7.4 7 16.5 11M7.4 17 16.5 13" />
          </svg>
          <h3>ノードキャンバス</h3>
          <p>ブリーフ、参考素材、動き。ブロックをつなげるだけで、その手順がそのままワークフローになります。</p>
        </div>
        <div className="land-cell">
          <svg className="land-glyph" viewBox="0 0 24 24" aria-hidden="true">
            <rect x="3.5" y="3.5" width="17" height="17" rx="5" />
            <path d="M9 15l6-6M10 9h5v5" />
          </svg>
          <h3>ワークフローを共有</h3>
          <p>つくった手順を公開し、ほかの人がコピーして自分の素材で使える共有機能を開発予定です。</p>
        </div>
        <div className="land-cell">
          <svg className="land-glyph" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M4 7.5A3.5 3.5 0 0 1 7.5 4h9A3.5 3.5 0 0 1 20 7.5v9a3.5 3.5 0 0 1-3.5 3.5h-9A3.5 3.5 0 0 1 4 16.5z" />
            <path d="M8.5 12h7M12 8.5v7" />
          </svg>
          <h3>マーケットプレイス</h3>
          <p>クリエイターがワークフローを販売し、買った人がレシピ全体を手に入れられる場を開発予定です。</p>
        </div>
      </section>

      <section className="land-panel land-steps" id="how">
        <div className="land-step">
          <span className="land-stepnum">01</span>
          <h3>ノードをつなぐ</h3>
          <p>ブリーフ、参考素材、スタイル、動き。ブロックを並べてつなぐだけ。</p>
        </div>
        <div className="land-step">
          <span className="land-stepnum">02</span>
          <h3>生成する</h3>
          <p>キャンバスが各ブロックを実行して、動画をつくります。</p>
        </div>
        <div className="land-step">
          <span className="land-stepnum">03</span>
          <h3>公開する</h3>
          <p>ワークフローの公開・購入機能は開発予定です。</p>
        </div>
      </section>

      <section className="land-panel land-cta">
        <h2><span className="u">さあ、</span><span className="u">レシピを</span><span className="u">つくろう。</span></h2>
        <PrimaryCta signedIn={signedIn} className="land-btn land-btn-grad" />
      </section>

      <footer className="land-foot">
        <span className="land-wordmark">AdSurf</span>
        <span className="land-foot-note">© 2026 AdSurf</span>
        {!signedIn && <Link to="/login" search={{ next: "/studio" }} className="land-login">ログイン</Link>}
      </footer>
    </div>
  );
}
