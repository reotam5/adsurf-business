import { useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import { authClient } from "../auth";
import "../landing.css";

const EXAMPLES = [
  { src: "/marketing-examples/marketing-demo.mp4", poster: "/marketing-examples/marketing-demo.jpg", label: "商品デモ", dur: "0:05" },
  { src: "/marketing-examples/marketing-product.mp4", poster: "/marketing-examples/marketing-product.jpg", label: "ビューティー", dur: "0:08" },
  { src: "/marketing-examples/marketing-ugc.mp4", poster: "/marketing-examples/marketing-ugc.jpg", label: "UGC", dur: "0:12" },
];

function PrimaryCta({ signedIn, className }: { signedIn: boolean; className: string }) {
  return signedIn
    ? <Link to="/studio" className={className}>スタジオを開く</Link>
    : <Link to="/login" search={{ next: "/studio" }} className={className}>はじめる</Link>;
}

function VideoCard({ src, poster, label, dur }: { src: string; poster: string; label: string; dur: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const toggle = () => {
    const v = ref.current;
    if (!v) return;
    if (v.paused) { void v.play(); } else { v.pause(); }
  };
  return (
    <figure className="land-vid">
      <div className="land-vid-frame">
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
        />
        {!playing && (
          <button type="button" className="land-play" onClick={toggle} aria-label={`${label}を再生`}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>
          </button>
        )}
      </div>
      <figcaption><span>{label}</span><span className="land-dur">{dur}</span></figcaption>
    </figure>
  );
}

function HeroArt() {
  const out = (
    <div className="node n-out">
      <div className="n-out-vid">
        <video
          src="/marketing-examples/marketing-product.mp4"
          poster="/marketing-examples/marketing-product.jpg"
          autoPlay
          muted
          loop
          playsInline
        />
      </div>
      <div className="n-out-bar"><strong>動画出力</strong><span>0:08</span></div>
    </div>
  );
  return (
    <>
      <div className="land-hero-art" aria-hidden="true">
        <div className="land-art-inner">
          <svg className="land-wires" viewBox="0 0 1040 440" preserveAspectRatio="none">
            <path d="M216 90 C 256 90 260 98 300 102" />
            <path d="M216 282 C 256 282 256 120 300 118" />
            <path d="M216 306 C 256 306 260 310 300 314" />
            <path d="M500 102 C 532 102 528 172 560 178" />
            <path d="M500 314 C 532 314 528 268 560 262" />
            <circle cx="216" cy="90" r="6" />
            <circle cx="300" cy="102" r="6" />
            <circle cx="216" cy="282" r="6" />
            <circle cx="300" cy="118" r="6" />
            <circle cx="216" cy="306" r="6" />
            <circle cx="300" cy="314" r="6" />
            <circle cx="560" cy="178" r="6" />
            <circle cx="560" cy="262" r="6" />
          </svg>
          <div className="node n-brief">
            <span className="node-tag">入力</span>
            <strong>ブリーフ</strong>
            <p>新商品の紹介動画をつくりたい</p>
          </div>
          <div className="node n-refs">
            <span className="node-tag">素材</span>
            <strong>参考素材</strong>
            <p>参照画像.jpg<br />参考動画.mp4</p>
          </div>
          <div className="node n-board">
            <span className="node-tag">編集</span>
            <strong>ストーリーボード</strong>
            <div className="scenes"><span>シーン1</span><span>シーン2</span><span>シーン3</span></div>
          </div>
          <div className="node n-motion">
            <span className="node-tag">生成</span>
            <strong>動き</strong>
            <div className="scenes"><span>カメラ</span><span>被写体</span></div>
          </div>
          {out}
        </div>
      </div>
      <div className="land-hero-art-mobile" aria-hidden="true">
        <div className="land-miniflow">
          <span>ブリーフ</span><i /> <span>ボード</span><i /> <span>動き</span>
        </div>
        {out}
      </div>
    </>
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
          <a href="#examples">つくれるもの</a>
          <a href="#features">使い方</a>
        </span>
        <span className="land-nav-actions">
          {!signedIn && <Link to="/login" search={{ next: "/studio" }} className="land-login">ログイン</Link>}
          <PrimaryCta signedIn={signedIn} className="land-btn land-btn-dark" />
        </span>
      </nav>

      <div className="land-board">
        <header className="land-hero">
          <div className="land-hero-copy">
            <p className="land-eyebrow"><span className="land-eyebrow-dot" />ノードベース AI 動画スタジオ</p>
            <h1>
              <span className="u">動画を</span><span className="u">つくる。</span><br />
              <span className="u">レシピを</span><span className="u">シェアする。</span>
            </h1>
            <p className="land-sub">ブリーフや参考素材をブロックとしてつなぎ、動画をつくる手順をひとつのキャンバスで組み立てるAIスタジオです。ワークフローの共有・販売機能は開発予定です。</p>
            <div className="land-ctas">
              <PrimaryCta signedIn={signedIn} className="land-btn land-btn-grad" />
              <a href="#examples" className="land-textlink">つくれるものを見る<span aria-hidden="true"> →</span></a>
            </div>
          </div>
          <HeroArt />
        </header>

        <section className="land-showcase" id="examples">
          <div className="land-sechead">
            <h2>つくれるもの</h2>
            <p>AdSurfで生成した動画のサンプルです。</p>
          </div>
          <div className="land-vids">
            {EXAMPLES.map((v) => (
              <div className="land-vidcell" key={v.src}>
                <VideoCard {...v} />
              </div>
            ))}
          </div>
        </section>

        <section className="land-steps" id="features">
          <div className="land-step">
            <span className="land-stepnum">01</span>
            <h3>ノードをつなぐ</h3>
            <p>ブリーフ、参考素材、動き。ブロックをつなげるだけで、手順がそのままワークフローになります。</p>
          </div>
          <div className="land-step">
            <span className="land-stepnum">02</span>
            <h3>生成する</h3>
            <p>キャンバスが各ブロックを実行して、動画をつくります。</p>
          </div>
          <div className="land-step">
            <span className="land-stepnum">03</span>
            <h3>公開する</h3>
            <p>ワークフローの共有・購入機能は開発予定です。</p>
          </div>
        </section>

        <section className="land-cta">
          <h2><span className="u">さあ、</span><span className="u">レシピを</span><span className="u">つくろう。</span></h2>
          <PrimaryCta signedIn={signedIn} className="land-btn land-btn-grad" />
        </section>
      </div>

      <footer className="land-foot">
        <span className="land-wordmark">AdSurf</span>
        <span className="land-foot-note">© 2026 AdSurf</span>
        {!signedIn && <Link to="/login" search={{ next: "/studio" }} className="land-login">ログイン</Link>}
      </footer>
    </div>
  );
}
