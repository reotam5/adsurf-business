import { Fragment, createContext, useContext, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { getBezierPath, Position } from "@xyflow/react";
import { ArrowRight } from "lucide-react";
import { authClient } from "../auth";
import { billing, type PublicBillingOffers } from "../api";
import { toast } from "../toasts";
import i18n from "../i18n";
import { LanguageSelect } from "../language-select";
import "../landing.css";
import "../public-offers.css";
// Registers the shared dotted-background link animation (dot-links.ts). This file is
// imported eagerly by app.tsx, so the effect loads with the main bundle and self-limits
// to the dotted surfaces of whatever route is showing.
import "../dot-links";

/* #79: keep card-title phrases whole so no lone character wraps (split after を/と in JA, at spaces in EN) */
function cardTitleParts(text: string) {
  return text
    .split(/(?<=[をと])(?!$)|\s+/)
    .filter(Boolean)
    .map((part, i) => (
      <Fragment key={i}>
        {i > 0 && /\s/.test(text) ? " " : null}
        <span className="land-nowrap-phrase">{part}</span>
      </Fragment>
    ));
}

function headlineParts(text: string) {
  return text
    .split(/(?<=[。.、])\s*/)
    .filter(Boolean)
    .map((part, i) => (
      <Fragment key={i}>
        {i > 0 && /\s/.test(text) ? " " : null}
        <span className="land-nowrap-phrase">{part}</span>
      </Fragment>
    ));
}

type Lang = "ja" | "en";

const EN: Record<string, string> = {
  "AIの進化とともに、メディア制作も進化しています。アドサーフは、新しい時代に合った制作方法を日々研究し、世界中の作品づくりを応援しています。":
    "AI keeps changing how media gets made. AdSurf studies what creation looks like in this new era and backs the people making things, everywhere.",
  "「湯気の立つスープの広告をつくりたい」のように、やりたいことを書きます。参考の画像や動画も置けます。":
    'Write down what you want - "an ad for a steaming bowl of soup" is plenty. You can drop in reference images or video too.',
  "実行すると、AIが順番に生成します。ひとつのお題を動画用と広告画像用の指示に分け、それぞれの生成につなぐこともできます。":
    "Run it, and AI generates each step in turn. You can branch one brief into video and ad image prompts, then connect each to its generation step.",
  "サンプル - ひとつのお題から動画と広告画像をつくるワークフロー": "Sample: one brief becomes a video and an ad image",
  "テキストのお題を動画生成につなぐ、実際の編集画面を使った操作例":
    "A real editor session: a text brief wired into video generation",
  商品PR動画: "Product promo",
  "商品写真1枚から、紹介に使える短い動画に。": "One product photo becomes a short intro video.",
  ビューティー: "Beauty",
  "ブリーフと参考素材から、世界観のある映像に。":
    "A brief plus reference material becomes footage with a world of its own.",
  "お題から、SNSにそのまま出せるクリップに。": "From prompt to a clip that's ready for social.",
  "プログラミングの知識は必要ですか?": "Do I need to know how to code?",
  "必要ありません。参考素材やAIノードをつなぐだけで、メディアをつくる手順を組み立てられます。":
    "You don't. Connect your assets and AI nodes, and you've built a production workflow.",
  "生成に失敗したらクレジットはどうなりますか?": "What happens to my credits if a generation fails?",
  スタジオを開く: "Open Studio",
  はじめる: "Get started",
  "動画を再生できませんでした。もう一度お試しください。": "The video couldn't play. Please try again.",
  サンプル: "Sample",
  "動画を読み込めませんでした。ページを再読み込みしてください。": "The video didn't load. Please reload the page.",
  完成動画のサンプル: "Sample final video",
  "TEXT / お題": "TEXT / Prompt",
  完成動画: "Final video",
  "AdSurf トップへ": "AdSurf home",
  メインメニュー: "Main menu",
  料金: "Pricing",
  作例: "Examples",
  仕組み: "How it works",
  ログイン: "Log in",
  "AI x メディア制作 // 日本語対応": "AI x Media Creation // Japanese support",
  "AI生成がお金になるプラットフォーム。": "The platform where AI generation can pay.",
  最初のワークフローを動かす: "Run your first workflow",
  "あなたの想像力を形にしよう。": "Bring your ideas to life.",
  "メディアの幅は無限大。": "No limit to what you can make.",
  "はじめる前に。": "Before you start.",
  フッター: "Footer",
  利用規約: "Terms of Service",
  特定商取引法に基づく表記: "Specified Commercial Transactions Act notice",
  プライバシーポリシー: "Privacy Policy",
  再生: "Play",
  "IMAGE / 画像生成": "IMAGE / Image gen",
  "VIDEO / 動画生成": "VIDEO / Video gen",
  "OUTPUT / 完成": "OUTPUT / Result",
  つなぐ: "Connect",
  報酬を設定して共有できる: "Share with rewards on",
  組み立てる: "Assemble",
  "直す・確かめる": "Fix and check",
  "気になる部分の修正も、実行前のクレジット確認も、会話の中で完結します。":
    "Tweak what you don't like and check the credit cost before you run - all in the same conversation.",
  動かす: "Run",
  "生成の実行と結果の受け取りまで任せられます。": "It runs the generations and hands you the results.",
  "ほかのクリエイターの「つくり方」が見える。": "See how other creators make theirs.",
  中身を見る: "Look inside",
  コピーして土台に: "Copy it and make it yours",
  "プランを選んで、制作をはじめる。": "Pick a plan to start creating and earn incentives.",
  "AdSurfの利用にはプラン登録が必要です。月払いと年払いを選べます。": "AdSurf runs on a plan - pay monthly or yearly.",
  保存容量: "Storage",
  "プランに登録していない方には、ワークフローの中身はぼかして表示されます。登録後に中身を確認できます。":
    "Without a plan, shared workflows stay blurred. Subscribe to see what's inside.",
  "素材はどのくらい保存できますか?": "How much can I store?",
  "MCPに対応したAIと接続します。アプリ内でClaudeとChatGPTの接続手順を案内しています。MCP接続はPro / Maxプランで利用できます。":
    "Connect any MCP-compatible AI - the app walks you through Claude and ChatGPT setup. MCP comes with Pro and Max.",
  "ワークフローを共有すると何が起きますか?": "What happens when I share a workflow?",
  "他の人がそのワークフローで自分の素材を生成できるようになります。報酬を有効にして共有した場合、クレジットを使った生成があると、その利用に応じた報酬があなたのアカウントに記録されます。":
    "Other people can run it with their own assets. Share with rewards on, and every credit-spending run earns you a share.",
  "気に入ったワークフローはコピーして、自分向けに直せます。報酬対象のワークフローは、コピー先でのクレジットを使った生成も元の作者の報酬につながります。":
    "Copy any workflow you like and adapt it. On reward-enabled workflows, credit-spending runs from copies still earn for the original creator.",
  商品の紹介動画をつくりたい: "Make a product intro video",
  商品のイメージ画像をつくる: "Generate a product concept image",
  つながった画像をもとに動画を生成: "Generate a video from the connected image",
  共有する: "Share",
  "テキストが、動画になる。": "Text becomes video.",
  "画像も、音声も。": "Images and audio too.",
  AIに手伝ってもらう: "Get help from your AI",
  ClaudeやChatGPTから指示できる: "Direct it from Claude or ChatGPT",
  学ぶ: "Learn",
  ほかのクリエイターの手順を見られる: "See other creators' workflows",
  "お題から、作品ができるまで。": "From brief to finished work.",
  "AdSurfでは、入力やAI生成など、ひとつひとつのステップを「ノード」と呼びます。ノードを線でつなぐと、前の結果が次の材料になります。このつながり全体が「ワークフロー」、つまり生成の手順です。":
    "In AdSurf, every step - an input, an AI generation - is a node. Connect nodes with lines and one result feeds the next. The whole chain is a workflow: your recipe for making things.",
  お題と素材を入れる: "Add your brief and assets",
  AIが順番につくる: "AI builds it step by step",
  作品ができあがる: "Get the finished work",
  "完成した動画や画像は保存して、そのまま使えます。ワークフローは保存して何度でも使えます。":
    "Finished videos and images are saved, ready to use. Your workflow is saved too - run it again any time.",
  "いつものAIに、お願いできる。": "Ask the AI you already use.",
  "ClaudeやChatGPTなどのAIアシスタントと接続すると、会話しながらワークフローを組み立て、修正し、実行できます。":
    "Connect an assistant like Claude or ChatGPT and build, fix, and run workflows just by chatting.",
  "対応状況はAIアプリによって異なります。接続はPro / Maxプランで利用でき、生成にはAdSurfのクレジットが使われます。":
    "What you can connect depends on your AI app. MCP is on Pro and Max; generations spend AdSurf credits.",
  "「こんな動画をつくりたい」と伝えるだけで、AIが手順を組み立てます。":
    "Tell it what you want to make - AI builds the workflow for you.",
  "つくったワークフローは、リンクひとつで共有できます。共有は任意で、自分の作品づくりには必要ありません。":
    "Share any workflow with one link. It's optional - you never need it for your own work.",
  リンクで共有: "Share by link",
  "完成したワークフローはリンクひとつで共有。ほかの人が同じ手順で、自分の素材を生成できます。":
    "Share a finished workflow with a single link - others run the same steps on their own assets.",
  使われると報酬に: "Earn when it's used",
  "報酬を有効にした共有ワークフローで、ほかの人がクレジットを使って生成すると、その利用に応じた報酬があなたにたまります。":
    "When someone spends credits on a workflow you shared with rewards on, a share of that usage lands in your account.",
  "共有されたワークフローから学んで、あなたの作品に。": "Learn from shared workflows, then make them yours.",
  "メディアの幅は無限大。たとえば「テキスト → 画像 → 動画」のような手順がつくれます。":
    "Make anything you can chain together - like text → image → video.",
  "共有リンクを開くと、どのノードがどうつながっているかを見られます。":
    "Open a shared link and see exactly how the nodes connect.",
  すべてのプランに: "Every plan includes",
  "共有リンクを開くにはプランが必要ですか?": "Do I need a plan to open a shared link?",
  "プランの保存容量の範囲で保存されます。": "It's stored within your plan's storage.",
  "AIに制作を手伝ってもらうには?": "How do I get an AI to help me create?",
  "最初の作品を、つくろう。": "Make your first piece.",
  "あなたの想像力で、世界を魅了しよう。": "Amaze the world with your imagination.",
  "あなたの作品が、ほかの人の制作に役立つ。": "Your work can help someone else create.",
  "クレジット 500/月 · 保存容量 1 GiB": "500 credits/month · 1 GiB storage",
  "クレジット 1,100/月 · 保存容量 10 GiB · MCP": "1,100 credits/month · 10 GiB storage · MCP",
  "クレジット 2,300/月 · 保存容量 100 GiB · MCP": "2,300 credits/month · 100 GiB storage · MCP",
  "表示価格は米ドル・税別です。": "Prices in USD, before tax.",
  "共有されたワークフローは、使うだけでなく、中身を見て学べます。プランに登録すると、ノードの構成やつながりを確認できます。":
    "Shared workflows are for learning, not just using. With a plan, you can look inside and see how the nodes connect.",
  "月額プランに登録していない方には、ワークフローの中身はぼかして表示されます。登録後に中身を確認できます。":
    "Without a monthly plan, shared workflows stay blurred. Subscribe to see what's inside.",
  "月額プランの保存容量の範囲で保存されます。アプリの利用には有効な月額プランが必要です。":
    "Storage is capped by your plan. Using the app takes an active monthly plan.",
  "月額プランで、制作をはじめる。": "Start creating with a monthly plan.",
  "AdSurfの利用には月額プランへの登録が必要です。追加クレジットも購入できます。":
    "AdSurf needs a monthly plan. Top up with credit packs whenever you need more.",
  "月額プランのクレジットを使って生成します。登録中は追加パックを購入できます。":
    "Generations spend your plan's credits. Subscribers can buy extra packs.",
  新商品の紹介動画をつくりたい: "Make an intro video for a new product",
  "IMAGE / 素材": "IMAGE / Asset",
  "参照画像.jpg / 参考動画.mp4": "reference.jpg / reference.mp4",
  "VIDEO / 映像": "VIDEO / Footage",
  "3カット、各5秒。BGMも付けて生成": "3 cuts, 5 seconds each. BGM included.",
  "忙しい朝を過ごす人へ、新作スキンケアを届けたい。": "Bring new skincare to people with busy mornings.",
  "使う様子と質感が伝わる広告案を。": "Suggest an ad that shows the routine and feel.",
  "この案を、商品が主役の画像広告に。": "Turn this concept into an image ad starring the product.",
  "この案を、使う様子の動画広告に。": "Turn this concept into a video ad of it in use.",
  "LLM / アイデア": "LLM / Ideas",
  広告制作ワークフローのデモ: "Ad creation workflow demo",
  スキンケアの画像広告サンプル: "Sample skincare image ad",
  スキンケアの動画広告サンプル: "Sample skincare video ad",
  動画を一時停止: "Pause video",
  動画を再生: "Play video",
  一時停止: "Pause",
  "朝のケアを、ひと呼吸の時間に。": "A moment for your morning.",
  "IMAGE / ラフ": "IMAGE / Rough",
  元のキャラ画像: "Original character image",
  "LLM / キャラ設定": "LLM / Char design",
  "キャラシート用の設定を。": "Create the settings for a character sheet.",
  "IMAGE / キャラシート": "IMAGE / Char sheet",
  "元画像と設定からシートに。": "Turn the image and settings into a sheet.",
  "LLM / ストーリー": "LLM / Story",
  "このキャラの短い物語を。": "Write a short story for this character.",
  "公園で犬とボール遊び。": "Playing ball with the dog in the park.",
  "シートと物語から動画に。": "Turn the sheet and story into a video.",
  キャラクターシート: "Character sheet",
  キャラクター動画: "Character video",
  キャラクター制作ワークフローのデモ: "Character creation workflow demo",
  素材画像: "Source image",
  キャラクターの詳細を書き出す: "Write up the character's details",
  元画像と詳細から綺麗なキャラ画像を作る: "Turn the source and details into a polished character image",
  キャラクターを元にストーリーを作る: "Build a story around the character",
  キャラ画像とストーリーから動画を作る: "Turn the character image and story into a video",
  ワークフローを組み立てる: "Build your workflow",
  "ノードを線でつなぐと、前の結果が次の材料になります。ひとつのお題を画像用と動画用に分けるなど、手順は自由に組み立てられます。":
    "Connect nodes with lines and one result feeds the next. Arrange the steps freely - you can even branch one brief into image and video.",
  "ノードを線でつないで、制作の手順を組み立てます。前の結果を次の材料にしたり、複数の生成に分けたりできます。":
    "Connect nodes to build your workflow. Use one step's output in the next, or branch into multiple paths.",
  "ノードを線でつないで、制作の手順を組み立てます。組み立て方は無限大。たくさんのAIを組み合わせて作品を作りましょう。":
    "Connect nodes to build your workflow. There's no single right way - combine as many AI tools as you like and make something.",
  "失敗が確定した生成は、使用したクレジットを全額返却します。タイムアウトなどで結果を確認できない場合は、確認が終わるまで精算が保留されます。":
    "Credits used by a generation are returned in full once its failure is confirmed. If the outcome is still unknown, such as after a timeout, settlement stays pending until it is checked.",
  "毎月のクレジット付与、保存容量、失敗が確定した生成のクレジット全額返却。":
    "Monthly credits, storage, and full credit refunds for confirmed failed generations.",
};

const LangCtx = createContext<Lang>("ja");

const creatorCopy: Record<string, string> = {
  "商品写真1枚から、短尺のPR動画に。": "One product photo becomes a short intro video.",
  "アイデアから、SNSに投稿できるショート動画に。": "From prompt to a clip that's ready for social.",
  "プログラミングの知識は必要ですか？": "Do I need to know how to code?",
  "必要ありません。画面上で素材や生成ステップをつなげて、制作手順を組み立てられます。":
    "You don't. Connect your assets and AI nodes, and you've built a production workflow.",
  "生成に失敗した場合、クレジットは戻りますか？": "What happens to my credits if a generation fails?",
  制作事例: "Examples",
  よくある質問: "Before you start.",
  "プランを選んで、制作をはじめて、インセンティブを稼ぐ。": "Pick a plan to start creating and earn incentives.",
  "AdSurfのご利用には有料プランへの登録が必要です。お支払いは月払い・年払いから選べます。":
    "AdSurf runs on a plan - pay monthly or yearly.",
  "共有リンクはどなたでも開けます。詳しい制作手順を見るには、有料プランへの登録が必要です。":
    "Without a plan, shared workflows stay blurred. Subscribe to see what's inside.",
  "ファイルはどのくらい保存できますか？": "How much can I store?",
  "Pro・Maxプランでは、MCPに対応したChatGPTやClaudeと連携できます。設定手順はアプリ内でご確認いただけます。":
    "Connect any MCP-compatible AI - the app walks you through Claude and ChatGPT setup. MCP comes with Pro and Max.",
  全プラン共通: "Every plan includes",
  "共有されたワークフローを見るには、有料プランが必要ですか？": "Do I need a plan to open a shared link?",
  "ChatGPTやClaudeと連携できますか？": "How do I get an AI to help me create?",
  キャラクターの設定を考える: "Write up the character's details",
  ラフと設定からキャラクターシートをつくる: "Turn the source and details into a polished character image",
  キャラクターに合わせて物語を考える: "Build a story around the character",
  キャラクターと物語を動画にする: "Turn the character image and story into a video",
  "はい。生成の失敗が確定した時点で、使用したクレジットをすべてお戻しします。タイムアウトなどで結果を確認できない場合は、確認が終わるまで精算が保留されます。":
    "Credits used by a generation are returned in full once its failure is confirmed. If the outcome is still unknown, such as after a timeout, settlement stays pending until it is checked.",
  "保存容量はご契約のプランによって異なります。各プランの容量は料金欄でご確認いただけます。":
    "Storage depends on your plan. See pricing for each plan’s allowance.",
  バズ動画を再現: "Viral video copy",
  "話題の着せ替え動画を、自分のコーデでアレンジ。": "Put your own spin on a viral outfit-change trend.",
  "つくったAI動画を、収益に。": "Your AI videos can pay you.",
  "AdSurfなら、AI動画の制作手順をワークフローとして共有できます。ほかのクリエイターがそのワークフローでクレジットを使って生成すると、報酬がたまります。":
    "Make AI videos with AdSurf and share the workflow behind them. Earn rewards when other creators spend credits generating with your workflow.",
  AI動画をつくる: "Create a video",
  報酬のしくみ: "How you earn",
  "みんな、どんな動画で稼いでる？": "See what other creators got paid for",
  "商品PRからSNS広告まで。気になる動画を、次の一本のヒントに。":
    "From product promos to social ads, a video can earn when others pay to use the workflow behind it.",
  "動画をつくる。つくり方を共有する。": "Make a video. Share how you made it.",
  "使われると報酬に。": "Earn when it's used.",
  "アイデアを入力したり、商品写真をアップロードしたりして、AIで動画をつくります。":
    "Start with an idea or a product photo and turn it into a video in AdSurf.",
  つくり方を共有する: "Share how you made it",
  "制作手順をワークフローとして保存し、報酬をオンにして共有します。ほかのクリエイターは、自分の素材で同じ手順を使えます。":
    "Share the steps behind your video as a workflow with rewards enabled. Other creators can use those steps with their own assets.",
  再現されるとインセンティブ: "Earn incentives",
  "共有したワークフローでほかの人がクレジットを使って生成すると、利用に応じて報酬が加算されます。":
    "When another creator spends credits generating with your workflow, you earn a reward based on their usage.",
  "どんなときに報酬が発生しますか？": "What earns me rewards?",
  "報酬をオンにして共有したワークフローで、ほかのクリエイターがクレジットを使って生成すると報酬が発生します。":
    "You earn rewards when other creators spend credits generating with a workflow you’ve shared with rewards enabled.",
  "ワークフローは非公開のまま使えますか？": "Do I have to share my workflow?",
  "はい。自分用のワークフローは非公開のまま使えます。ほかの人にも使ってもらいたいときに共有できます。":
    "You can keep workflows private for your own projects. Share one whenever you’re ready.",
  "AI動画づくりをはじめよう。": "Create your first AI video.",
};

function useT() {
  const lang = useContext(LangCtx);
  return (ja: string) => (lang === "en" ? (creatorCopy[ja] ?? EN[ja] ?? ja) : ja);
}

const landingCharacterPath = (name: string) => "/landing-character/" + name;

const EXAMPLES = [
  {
    src: "/marketing-examples/marketing-demo.mp4",
    poster: "/marketing-examples/marketing-demo.jpg",
    label: "商品PR動画",
    desc: "商品写真1枚から、短尺のPR動画に。",
    dur: "0:05",
  },
  {
    src: "/marketing-examples/fan-outfit-change.mp4",
    poster: "/marketing-examples/fan-outfit-change.jpg",
    label: "バズ動画を再現",
    desc: "話題の着せ替え動画を、自分のコーデでアレンジ。",
    dur: "0:15",
    portrait: true,
  },
  {
    src: "/marketing-examples/marketing-ugc.mp4",
    poster: "/marketing-examples/marketing-ugc-poster.jpg",
    label: "UGC",
    desc: "アイデアから、SNSに投稿できるショート動画に。",
    dur: "0:12",
  },
];

const FAQS = [
  {
    q: "どんなときに報酬が発生しますか？",
    a: "報酬をオンにして共有したワークフローで、ほかのクリエイターがクレジットを使って生成すると報酬が発生します。",
  },
  {
    q: "ワークフローは非公開のまま使えますか？",
    a: "はい。自分用のワークフローは非公開のまま使えます。ほかの人にも使ってもらいたいときに共有できます。",
  },
  {
    q: "プログラミングの知識は必要ですか？",
    a: "必要ありません。画面上で素材や生成ステップをつなげて、制作手順を組み立てられます。",
  },
  {
    q: "共有されたワークフローを見るには、有料プランが必要ですか？",
    a: "共有リンクはどなたでも開けます。詳しい制作手順を見るには、有料プランへの登録が必要です。",
  },
  {
    q: "生成に失敗した場合、クレジットは戻りますか？",
    a: "はい。生成の失敗が確定した時点で、使用したクレジットをすべてお戻しします。タイムアウトなどで結果を確認できない場合は、確認が終わるまで精算が保留されます。",
  },
  {
    q: "ファイルはどのくらい保存できますか？",
    a: "保存容量はご契約のプランによって異なります。各プランの容量は料金欄でご確認いただけます。",
  },
  {
    q: "ChatGPTやClaudeと連携できますか？",
    a: "Pro・Maxプランでは、MCPに対応したChatGPTやClaudeと連携できます。設定手順はアプリ内でご確認いただけます。",
  },
];

function PrimaryCta({ signedIn, className, arrow = false }: { signedIn: boolean; className: string; arrow?: boolean }) {
  const t = useT();
  const content = (
    <>
      {signedIn ? t("スタジオを開く") : t("AI動画をつくる")}
      {arrow && <ArrowRight size={18} aria-hidden="true" className="land-ar" />}
    </>
  );
  return signedIn ? (
    <Link to="/studio" className={className}>
      {content}
    </Link>
  ) : (
    <Link to="/login" search={{ next: "/studio" }} className={className}>
      {content}
    </Link>
  );
}

function GalleryCard({
  src,
  poster,
  label,
  desc,
  dur,
  portrait,
}: {
  src: string;
  poster: string;
  label: string;
  desc: string;
  dur: string;
  portrait?: boolean;
}) {
  const t = useT();
  const ref = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const toggle = () => {
    const v = ref.current;
    if (!v) return;
    if (v.paused) {
      void v.play().catch(() => toast(t("動画を再生できませんでした。もう一度お試しください。"), true));
    } else {
      v.pause();
    }
  };
  return (
    <div className={portrait ? "land-wf land-wf-portrait" : "land-wf"}>
      <div className="land-thumb">
        {portrait && <img className="land-portrait-backdrop" src={poster} alt="" />}
        <span className="land-boxtag">{t("サンプル")}</span>
        <video
          ref={ref}
          src={src}
          poster={poster}
          preload="none"
          playsInline
          controls={playing}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
          onError={() => toast(t("動画を読み込めませんでした。ページを再読み込みしてください。"), true)}
        />
        <button
          type="button"
          className={playing ? "land-play-surface is-playing" : "land-play-surface"}
          onClick={toggle}
          aria-label={playing ? t("動画を一時停止") + ": " + t(label) : t("再生") + ": " + t(label)}
        >
          <span className="land-lp" aria-hidden="true" />
        </button>
        {!playing && <span className="land-dur">{dur}</span>}
      </div>
      <div className="land-info">
        <h3>{t(label)}</h3>
        <p className="land-d">{t(desc)}</p>
      </div>
    </div>
  );
}

export function LandingPage() {
  const [lang, setLang] = useState<Lang>(() => (i18n.language === "en" ? "en" : "ja"));
  const [offers, setOffers] = useState<PublicBillingOffers | null>(null);
  const [offersStatus, setOffersStatus] = useState<"loading" | "ready" | "error">("loading");
  const [offerAttempt, setOfferAttempt] = useState(0);
  useEffect(() => {
    const onLang = (l: string) => setLang(l === "en" ? "en" : "ja");
    i18n.on("languageChanged", onLang);
    return () => {
      i18n.off("languageChanged", onLang);
    };
  }, []);
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);
  useEffect(() => {
    let alive = true;
    setOffers(null);
    setOffersStatus("loading");
    void billing
      .publicOffers()
      .then((result) => {
        if (!alive) return;
        setOffers(result);
        setOffersStatus("ready");
      })
      .catch(() => {
        if (alive) setOffersStatus("error");
      });
    return () => {
      alive = false;
    };
  }, [offerAttempt]);
  return (
    <LangCtx.Provider value={lang}>
      <LandingInner offers={offers} offersStatus={offersStatus} onRetry={() => setOfferAttempt((value) => value + 1)} />
    </LangCtx.Provider>
  );
}

type NodeStatus = "idle" | "running" | "done";

const NODE_IDS = ["N1", "N2", "N3", "N4", "N5"] as const;
const NODE_DUR: Record<string, number> = { N1: 700, N2: 1200, N3: 1800, N4: 1200, N5: 2200 };

const NODE_EDGES = [
  ["N1", "N2"],
  ["N1", "N3", "down"],
  ["N2", "N3"],
  ["N3", "N4"],
  ["N3", "N5", "down"],
  ["N4", "N5"],
];

function NodeBoard() {
  const t = useT();
  const boardRef = useRef<HTMLDivElement>(null),
    svgRef = useRef<SVGSVGElement>(null),
    videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  const idle = () => Object.fromEntries(NODE_IDS.map((id) => [id, "idle"])) as Record<string, NodeStatus>;
  const [status, setStatus] = useState<Record<string, NodeStatus>>(idle);
  const pathsRef = useRef<SVGPathElement[]>([]);
  useEffect(() => {
    const board = boardRef.current,
      svg = svgRef.current;
    if (!board || !svg) return;
    const nodes: Record<string, HTMLElement> = {};
    board.querySelectorAll<HTMLElement>(".land-gnode").forEach((n) => {
      nodes[n.dataset.id!] = n;
    });
    const defs = document.createElementNS("http://www.w3.org/2000/svg", "defs");
    defs.innerHTML =
      '<marker id="land-character-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto" markerUnits="userSpaceOnUse"><path d="M2 2 L9 5 L2 8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></marker>';
    svg.appendChild(defs);
    const paths = NODE_EDGES.map(([from, to]) => {
      const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
      p.setAttribute("class", "land-wire");
      p.setAttribute("data-from", from);
      p.setAttribute("data-to", to);
      svg.appendChild(p);
      return p;
    });
    pathsRef.current = paths;
    const arrows = paths.map((_, i) => {
      const arrow = document.createElementNS("http://www.w3.org/2000/svg", "path");
      arrow.setAttribute("class", "land-direction-arrow");
      arrow.setAttribute("data-edge", String(i));
      arrow.setAttribute("d", "M-4.5 -4 L4.5 0 L-4.5 4 Z");
      arrow.setAttribute("fill", "#000");
      svg.appendChild(arrow);
      return arrow;
    });
    const place = () => {
      const W = board.clientWidth,
        gap = W < 420 ? 28 : 40,
        left = W < 420 ? 204 : 230,
        right = W - left - gap;
      NODE_IDS.forEach((id) => {
        nodes[id].style.width = (id === "N2" || id === "N4" ? right : left) + "px";
      });
      const n1 = nodes.N1,
        n2 = nodes.N2,
        n3 = nodes.N3,
        n4 = nodes.N4,
        n5 = nodes.N5;
      [n1, n3, n5].forEach((n) => {
        n.style.left = "0px";
      });
      [n2, n4].forEach((n) => {
        n.style.left = left + gap + "px";
      });
      n1.style.top = "0px";
      n2.style.top = "40px";
      n3.style.top = Math.max(n1.offsetHeight + 40, n2.offsetTop + n2.offsetHeight + 40) + "px";
      n4.style.top = n3.offsetTop + 55 + "px";
      n5.style.top = Math.max(n3.offsetTop + n3.offsetHeight + 40, n4.offsetTop + n4.offsetHeight + 40) + "px";
      board.style.height = n5.offsetTop + n5.offsetHeight + "px";
      NODE_EDGES.forEach(([from, to, kind], i) => {
        const a = nodes[from],
          b = nodes[to],
          r = board.getBoundingClientRect();
        const source = (
          kind === "down"
            ? a.querySelectorAll<HTMLElement>(".land-out")[a.querySelectorAll(".land-out").length - 1]
            : a.querySelector<HTMLElement>(".land-out")
        )!.getBoundingClientRect();
        const target = (
          kind === "down"
            ? b.querySelectorAll<HTMLElement>(".land-in")[b.querySelectorAll(".land-in").length - 1]
            : b.querySelector<HTMLElement>(".land-in")
        )!.getBoundingClientRect();
        const down = kind === "down",
          forward = a.offsetLeft < b.offsetLeft;
        const sourceX = source.x + source.width / 2 - r.x,
          sourceY = source.y + source.height / 2 - r.y;
        const targetX = down ? target.x + target.width / 2 - r.x : forward ? target.left - r.x : target.right - r.x,
          targetY = down ? target.top - r.y : target.y + target.height / 2 - r.y;
        const [path] = getBezierPath({
          sourceX,
          sourceY,
          targetX,
          targetY,
          sourcePosition: down ? Position.Bottom : forward ? Position.Right : Position.Left,
          targetPosition: down ? Position.Top : forward ? Position.Left : Position.Right,
        });
        paths[i].setAttribute("d", path);
        const length = paths[i].getTotalLength(),
          at = length * (kind === "down" ? 0.5 : 0.6),
          point = paths[i].getPointAtLength(at),
          before = paths[i].getPointAtLength(Math.max(0, at - 0.5)),
          after = paths[i].getPointAtLength(Math.min(length, at + 0.5)),
          angle = (Math.atan2(after.y - before.y, after.x - before.x) * 180) / Math.PI;
        arrows[i].setAttribute("transform", `translate(${point.x} ${point.y}) rotate(${angle})`);
      });
    };
    place();
    const ro = new ResizeObserver(place);
    ro.observe(board);
    NODE_IDS.forEach((id) => ro.observe(nodes[id]));
    return () => {
      ro.disconnect();
      paths.forEach((p) => p.remove());
      arrows.forEach((p) => p.remove());
      defs.remove();
    };
  }, []);
  useEffect(() => {
    let alive = true;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, reduced ? 0 : ms));
    const pulse = (index: number) =>
      new Promise<void>((resolve) => {
        const path = pathsRef.current[index],
          svg = svgRef.current;
        if (!path || !svg || reduced) {
          resolve();
          return;
        }

        const dot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
        dot.setAttribute("r", "5");
        dot.setAttribute("class", "land-pulse");
        dot.setAttribute("data-edge", String(index));
        svg.appendChild(dot);
        const start = performance.now(),
          length = path.getTotalLength();
        const frame = (now: number) => {
          if (!alive) {
            dot.remove();
            resolve();
            return;
          }

          const progress = Math.min(1, (now - start) / ([1, 2, 4, 5].includes(index) ? 400 : 350)),
            p = path.getPointAtLength(length * progress);
          dot.setAttribute("cx", String(p.x));
          dot.setAttribute("cy", String(p.y));
          if (progress < 1) requestAnimationFrame(frame);
          else {
            dot.remove();
            resolve();
          }
        };
        requestAnimationFrame(frame);
      });
    (async () => {
      if (reduced) {
        setStatus(Object.fromEntries(NODE_IDS.map((id) => [id, "done"])));
        pathsRef.current.forEach((p) => p.classList.add("land-live"));
        return;
      }

      await wait(600);
      while (alive) {
        const state = idle();
        setStatus({ ...state });
        pathsRef.current.forEach((p) => p.classList.remove("land-live"));
        await wait(100);
        for (const id of NODE_IDS) {
          if (!alive) return;
          const incoming = NODE_EDGES.map((e, i) => (e[1] === id ? i : -1)).filter((i) => i >= 0);
          incoming.forEach((i) => pathsRef.current[i]?.classList.add("land-live"));
          await Promise.all(incoming.map(pulse));
          if (!alive) return;
          state[id] = id === "N1" ? "done" : "running";
          setStatus({ ...state });
          await wait(NODE_DUR[id]);
          if (!alive) return;
          state[id] = "done";
          setStatus({ ...state });
        }

        let held = 0;
        while (alive && held < 3000) {
          await wait(100);
          if (videoRef.current?.paused !== false) held += 100;
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, []);
  const nodeClass = (id: string) =>
    "land-gnode" + (status[id] === "running" ? " land-running" : status[id] === "done" ? " land-done" : "");
  const glow = (id: string) => (
    <span className={"land-canvas-glow anode" + (status[id] === "running" ? " is-generating" : "")} aria-hidden="true">
      <span className="anode-card" />
    </span>
  );
  const side = (kind: string, top: string) => <i className={"land-port land-" + kind} style={{ left: "100%", top }} />;
  const down = (kind: string) => (
    <i className={"land-port land-" + kind} style={{ left: "50%", top: kind === "in" ? 0 : "100%" }} />
  );
  const toggleVideo = async () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      try {
        await v.play();
      } catch {
        setPlaying(false);
      }
    } else v.pause();
  };
  return (
    <div
      className="land-stage land-dots land-character-stage"
      id="board"
      aria-label={t("キャラクター制作ワークフローのデモ")}
    >
      <div className="land-board" ref={boardRef}>
        <svg className="land-wires" ref={svgRef} aria-hidden="true" />
        <div className={nodeClass("N1")} data-id="N1" style={{ ["--dur" as string]: `${NODE_DUR.N1}ms` }}>
          {glow("N1")}
          <header>
            {t("IMAGE / ラフ")}
            <span className="land-st">✓</span>
          </header>
          <div className="land-gbody">{t("素材画像")}</div>
          <div className="land-demo-media">
            <img src={landingCharacterPath("rough-character.png")} alt={t("素材画像")} />
          </div>
          {side("out", "60%")}
          {down("out")}
        </div>
        <div className={nodeClass("N2")} data-id="N2" style={{ ["--dur" as string]: `${NODE_DUR.N2}ms` }}>
          {glow("N2")}
          <header>
            {t("LLM / キャラ設定")}
            <span className="land-st">✓</span>
          </header>
          <div className="land-gbody">{t("キャラクターの設定を考える")}</div>
          <i className="land-port land-in" style={{ left: 0, top: "30%" }} />
          <i className="land-port land-out" style={{ left: 0, top: "60%" }} />
        </div>
        <div className={nodeClass("N3")} data-id="N3" style={{ ["--dur" as string]: `${NODE_DUR.N3}ms` }}>
          {glow("N3")}
          <header>
            {t("IMAGE / キャラシート")}
            <span className="land-st">✓</span>
          </header>
          <div className="land-gbody">{t("ラフと設定からキャラクターシートをつくる")}</div>
          <div className="land-demo-media">
            <img src={landingCharacterPath("character-sheet.jpg")} alt={t("キャラクターシート")} />
          </div>
          {side("in", "30%")}
          {down("in")}
          {side("out", "60%")}
          {down("out")}
        </div>
        <div className={nodeClass("N4")} data-id="N4" style={{ ["--dur" as string]: `${NODE_DUR.N4}ms` }}>
          {glow("N4")}
          <header>
            {t("LLM / ストーリー")}
            <span className="land-st">✓</span>
          </header>
          <div className="land-gbody">{t("キャラクターに合わせて物語を考える")}</div>
          <i className="land-port land-in" style={{ left: 0, top: "30%" }} />
          <i className="land-port land-out" style={{ left: 0, top: "60%" }} />
        </div>
        <div className={nodeClass("N5")} data-id="N5" style={{ ["--dur" as string]: `${NODE_DUR.N5}ms` }}>
          {glow("N5")}
          <header>
            {t("VIDEO / 動画生成")}
            <span className="land-st">✓</span>
          </header>
          <div className="land-gbody">{t("キャラクターと物語を動画にする")}</div>
          <div className="land-demo-media land-media">
            <video
              ref={videoRef}
              src={landingCharacterPath("character-video.mp4")}
              poster={landingCharacterPath("character-video-poster.jpg")}
              muted
              playsInline
              preload="metadata"
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onEnded={() => setPlaying(false)}
              aria-label={t("キャラクター動画")}
            />
            <button
              type="button"
              className="land-demo-play"
              aria-label={playing ? t("動画を一時停止") : t("動画を再生")}
              onClick={() => void toggleVideo()}
            >
              <span aria-hidden="true">{playing ? "Ⅱ" : "▶"}</span>
            </button>
          </div>
          {side("in", "30%")}
          {down("in")}
        </div>
      </div>
    </div>
  );
}

const formatUsd = (minor: number) => `US$${(minor / 100).toFixed(2).replace(/\.00$/, "")}`;
const formatStorage = (bytes: number) => `${bytes / 2 ** 30} GiB`;

function LandingInner({
  offers,
  offersStatus,
  onRetry,
}: {
  offers: PublicBillingOffers | null;
  offersStatus: "loading" | "ready" | "error";
  onRetry: () => void;
}) {
  const lang = useContext(LangCtx);
  const t = useT();
  const session = authClient.useSession();
  const signedIn = Boolean(session.data?.user);
  const navigate = useNavigate();
  const publishedOffers =
    offers?.plans.filter(
      (plan) =>
        plan.published &&
        plan.monthlyChargeMinor !== null &&
        plan.annualChargeMinor !== null &&
        plan.annualMonthlyEquivalentMinor !== null,
    ) ?? [];
  const formatCredits = (credits: number) => new Intl.NumberFormat(lang === "ja" ? "ja-JP" : "en-US").format(credits);
  useEffect(() => {
    if (!session.isPending && signedIn) navigate({ to: "/studio", replace: true });
  }, [session.isPending, signedIn, navigate]);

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
    <div className={`land land-locale-${lang}`}>
      <div className="land-sheet">
        <header className="land-topbar">
          <a className="land-brand" href="#top" aria-label={t("AdSurf トップへ")}>
            <img src="/brand-lockup.png" alt="AdSurf" className="brand-img land-brand-full" />
            <img src="/brand-mark.png" alt="" className="brand-img land-brand-mark" />
          </a>
          <nav className="land-nav" aria-label={t("メインメニュー")}>
            <a href="#loop">{t("報酬のしくみ")}</a>
            <a href="#gallery">{t("制作事例")}</a>
            <a href="#pricing">{t("料金")}</a>
            <a href="#faq">FAQ</a>
          </nav>
          <LanguageSelect />
          {!signedIn && (
            <Link to="/login" search={{ next: "/studio" }} className="land-login-link">
              {t("ログイン")}
            </Link>
          )}
          <PrimaryCta signedIn={signedIn} className="land-btn" />
        </header>

        <main id="top">
          <div className="land-grid land-hero-grid">
            <div className="land-lcol">
              <div className="land-lmain land-dots">
                <h1 className="land-brand-title">{cardTitleParts(t("つくったAI動画を、収益に。"))}</h1>
                <p className="land-lead">
                  {t(
                    "AdSurfなら、AI動画の制作手順をワークフローとして共有できます。ほかのクリエイターがそのワークフローでクレジットを使って生成すると、報酬がたまります。",
                  )}
                </p>
                <div className="land-cta land-creator-actions">
                  <PrimaryCta signedIn={signedIn} className="land-btn land-lg" arrow />
                  <a href="#loop">{t("報酬のしくみ")}</a>
                </div>
              </div>
            </div>
            <div className="land-ccol">
              <NodeBoard />
            </div>
          </div>

          <section id="loop">
            <div className="land-sec-label land-tag">{t("報酬のしくみ")}</div>
            <div className="land-grid">
              <div className="land-cell">
                <h2 className="land-loop-h2">
                  {headlineParts(t("動画をつくる。つくり方を共有する。"))}
                  <br />
                  {headlineParts(t("使われると報酬に。"))}
                </h2>
              </div>
            </div>
            <div className="land-grid land-steps land-creation-steps">
              <div className="land-step">
                <h3>{cardTitleParts(t("AI動画をつくる"))}</h3>
                <p>{t("アイデアを入力したり、商品写真をアップロードしたりして、AIで動画をつくります。")}</p>
              </div>
              <div className="land-step">
                <h3>{cardTitleParts(t("つくり方を共有する"))}</h3>
                <p>
                  {t(
                    "制作手順をワークフローとして保存し、報酬をオンにして共有します。ほかのクリエイターは、自分の素材で同じ手順を使えます。",
                  )}
                </p>
              </div>
              <div className="land-step">
                <h3>{cardTitleParts(t("再現されるとインセンティブ"))}</h3>
                <p>
                  {t("共有したワークフローでほかの人がクレジットを使って生成すると、利用に応じて報酬が加算されます。")}
                </p>
              </div>
            </div>
          </section>

          <section id="gallery">
            <div className="land-grid">
              <div className="land-cell">
                <h2>{t("みんな、どんな動画で稼いでる？")}</h2>
                <p className="land-lead">{t("商品PRからSNS広告まで。気になる動画を、次の一本のヒントに。")}</p>
              </div>
            </div>
            <div className="land-grid land-gallery">
              {EXAMPLES.map((video) => (
                <GalleryCard key={video.src} {...video} />
              ))}
            </div>
          </section>

          <section id="pricing">
            <div className="land-sec-label land-tag">{t("料金")}</div>
            <div className="land-grid land-two">
              <div className="land-cell">
                <h2>{headlineParts(t("プランを選んで、制作をはじめて、インセンティブを稼ぐ。"))}</h2>
                <p className="land-lead land-lead-pricing">
                  {t("AdSurfのご利用には有料プランへの登録が必要です。お支払いは月払い・年払いから選べます。")}
                </p>
              </div>
              <div className="land-cell">
                <div className="land-offer-slots" aria-busy={offersStatus === "loading"}>
                  {[0, 1, 2].map((index) => {
                    const plan = publishedOffers[index];
                    if (!plan)
                      return (
                        <div className="land-prow land-offer-row" key={index}>
                          {index === 0 && (
                            <div className="land-offer-notice">
                              <p role="status">
                                {offersStatus === "loading"
                                  ? lang === "ja"
                                    ? "公開料金を読み込み中です。"
                                    : "Loading current published prices…"
                                  : offersStatus === "error"
                                    ? lang === "ja"
                                      ? "料金を確認できません。"
                                      : "Current prices could not be verified."
                                    : lang === "ja"
                                      ? "現在、公開中のプラン料金はありません。"
                                      : "No plans are currently published for purchase."}
                              </p>
                              {offersStatus !== "loading" && (
                                <button type="button" className="land-btn land-ghost" onClick={onRetry}>
                                  {lang === "ja" ? "もう一度読み込む" : "Try again"}
                                </button>
                              )}
                            </div>
                          )}
                          {offersStatus === "loading" && (
                            <div className="land-offer-skeleton" aria-hidden="true">
                              <i />
                              <i />
                              <i />
                            </div>
                          )}
                        </div>
                      );
                    return (
                      <div className="land-prow land-offer-row" key={plan.key}>
                        <span className="land-ptag">/{String(index + 1).padStart(2, "0")}</span>
                        <h3>{plan.name}</h3>
                        <p className="land-offer-monthly">
                          {lang === "ja"
                            ? `月払い: ${formatUsd(plan.monthlyChargeMinor!)}/月`
                            : `${formatUsd(plan.monthlyChargeMinor!)}/month`}
                        </p>
                        <p>
                          {lang === "ja"
                            ? `年払い: ${formatUsd(plan.annualChargeMinor!)}/年を一括請求（月換算 ${formatUsd(plan.annualMonthlyEquivalentMinor!)}/月）`
                            : `${formatUsd(plan.annualChargeMinor!)}/year billed upfront (${formatUsd(plan.annualMonthlyEquivalentMinor!)}/month)`}
                        </p>
                        <p>
                          {lang === "ja"
                            ? plan.monthlyCredits === plan.annualMonthlyCredits
                              ? `${formatCredits(plan.monthlyCredits!)} クレジット/月 · 保存容量 ${formatStorage(plan.storageQuotaBytes)}${plan.key === "plan_intro" ? "" : " · MCP"}`
                              : `月払い ${formatCredits(plan.monthlyCredits!)} クレジット/月 · 年払い ${formatCredits(plan.annualMonthlyCredits!)} クレジット/月 · 保存容量 ${formatStorage(plan.storageQuotaBytes)}${plan.key === "plan_intro" ? "" : " · MCP"}`
                            : plan.monthlyCredits === plan.annualMonthlyCredits
                              ? `${formatCredits(plan.monthlyCredits!)} credits/month · ${formatStorage(plan.storageQuotaBytes)} storage${plan.key === "plan_intro" ? "" : " · MCP"}`
                              : `Monthly: ${formatCredits(plan.monthlyCredits!)} credits/month · annual: ${formatCredits(plan.annualMonthlyCredits!)} credits/month · ${formatStorage(plan.storageQuotaBytes)} storage${plan.key === "plan_intro" ? "" : " · MCP"}`}
                        </p>
                        {(!plan.monthlyAvailable || !plan.annualAvailable) && (
                          <p role="status">
                            {lang === "ja"
                              ? `購入停止中: ${[!plan.monthlyAvailable ? "月払い" : "", !plan.annualAvailable ? "年払い" : ""].filter(Boolean).join("・")}`
                              : `Unavailable for purchase: ${[!plan.monthlyAvailable ? "monthly billing" : "", !plan.annualAvailable ? "annual billing" : ""].filter(Boolean).join(" and ")}.`}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>
                <div className="land-prow">
                  <span className="land-ptag">/04 INCLUDED</span>
                  <h3>{t("全プラン共通")}</h3>
                  <p>{t("毎月のクレジット付与、保存容量、失敗が確定した生成のクレジット全額返却。")}</p>
                </div>
                <p className="land-note">
                  {lang === "ja"
                    ? "表示価格は米ドル・税別です。適用される税は購入時に加算されます。"
                    : "Prices are in USD before tax. Applicable tax is added at checkout."}
                </p>
                <PrimaryCta signedIn={signedIn} className="land-btn land-ghost land-pricing-link" />
              </div>
            </div>
          </section>
          <section id="faq">
            <div className="land-sec-label land-tag">FAQ</div>
            <div className="land-grid land-two">
              <div className="land-cell">
                <h2>{t("よくある質問")}</h2>
              </div>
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
            <div className="land-grid">
              <div className="land-final">
                <h2>{cardTitleParts(t("AI動画づくりをはじめよう。"))}</h2>
                <PrimaryCta signedIn={signedIn} className="land-btn land-lg" arrow />
              </div>
            </div>
          </section>
        </main>

        <footer className="land-footer">
          <span>ADSURF® © {new Date().getFullYear()}</span>
          <nav aria-label={t("フッター")}>
            <a href="#gallery">{t("制作事例")}</a>
            <a href="#pricing">{t("料金")}</a>
            <Link to="/legal/$page" params={{ page: "terms" }}>
              {t("利用規約")}
            </Link>
            <Link to="/legal/$page" params={{ page: "tokusho" }}>
              {t("特定商取引法に基づく表記")}
            </Link>
            <Link to="/legal/$page" params={{ page: "privacy" }}>
              {t("プライバシーポリシー")}
            </Link>
          </nav>
        </footer>
      </div>
    </div>
  );
}
