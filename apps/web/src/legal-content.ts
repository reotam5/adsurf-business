// Legal page copy. Source: reviewed proposal for issue #17. Owner decisions are recorded in the PR body.
export type LegalSection = { h: string; p: string[] };

export const LEGAL_CONTENT = {
  terms: {
    ja: [
      {
        h: "第1条（適用）",
        p: [
          "本規約は、Reo Tamai（AdSurf として運営、以下「運営」）が提供するノードベースAIメディア生成プラットフォーム「AdSurf」（以下「本サービス」）の利用条件を定めるものです。利用者は本規約に同意のうえ本サービスを利用するものとします。",
        ],
      },
      {
        h: "第2条（サービス内容）",
        p: [
          "本サービスは、画像・動画・音声などのメディアをAIで生成するワークフローの作成・実行・共有を提供します。本サービスの利用には、有効なプラン（Starter / Pro / Max）への登録が必要です。プラン登録者は、追加のクレジットパックを購入できます。",
        ],
      },
      {
        h: "第3条（アカウント）",
        p: [
          "1. 利用者は、Googleアカウントまたはメールアドレスによる認証でアカウントを作成します。",
          "2. 利用者は自己の責任においてアカウントを管理し、第三者への譲渡・貸与はできません。",
          "3. 未成年の方は、保護者の同意を得たうえでご利用ください。",
        ],
      },
      {
        h: "第4条（料金・支払い）",
        p: [
          "1. プランの料金は料金ページに表示する米ドル価格（税別）とし、月払いまたは年払い（12か月分一括）を選択できます。税は購入手続き時に加算されます。",
          "2. 支払いはクレジットカード（Stripeによる処理）に限ります。",
          "3. プランのアップグレードは差額を按分して即時に反映されます。ダウングレードは次の更新日から適用され、当期間の返金は行いません。",
          "4. 月払いから年払いへの変更は未利用分を差し引いて即時開始し、年払いから月払いへの変更は支払い済みの年間期間の終了時に切り替わります。",
        ],
      },
      {
        h: "第5条（クレジット）",
        p: [
          "1. 生成の実行にはクレジットを消費します。課金は実際の使用量に基づき確定します。",
          "2. 失敗がサーバーで確定した生成については、使用したクレジットを全額返却します。",
          "3. クレジットパックの返金は、購入後7日以内かつ当該パックのクレジットが未使用の場合に限り全額返金とし、個別に確認のうえ対応します。法令上必要な場合を除き、使用後の返金は行いません。",
          "4. サブスクリプションの返金申請は、適用される法令に従い個別に確認します。",
        ],
      },
      {
        h: "第6条（禁止事項）",
        p: [
          "利用者は以下の行為を行ってはなりません。",
          "- 著作権・肖像権その他第三者の権利を侵害するコンテンツの生成・アップロード・公開",
          "- 有名人や第三者に似せた画像・動画を、その本人の許諾なく生成・公開する行為",
          "- 公序良俗に反する不適切な内容の生成・公開",
          "- 法令に違反する行為、犯罪に利用する行為",
          "- 本サービスの妨害、不正アクセス、レート制限の回避、リバースエンジニアリング",
          "- 本サービスへのアクセス権の第三者への再販・共有",
        ],
      },
      {
        h: "第7条（ワークフローの公開とクリエイター報酬）",
        p: [
          "1. 利用者は自らのワークフローを任意で公開できます。公開にあたり、利用に応じた報酬の受け取りを有効にできます。",
          "2. 報酬の条件・計算方法・支払時期はアプリ内の案内に従います。報酬の受け取りにはStripe Connectへの登録と、対象地域その他の条件を満たすことが必要です。",
          "3. 自己のワークフローを自ら利用した場合は報酬の対象外です。",
        ],
      },
      {
        h: "第8条（知的財産）",
        p: ["本サービス自体（ソフトウェア、デザイン、ドキュメント等）に関する知的財産権は運営に帰属します。"],
      },
      {
        h: "第9条（サービスの変更・中断・終了）",
        p: ["運営は、必要に応じて本サービスの内容の変更、一時中断または終了を行うことがあります。"],
      },
      {
        h: "第10条（免責）",
        p: [
          "運営は、本サービスが中断なく動作すること、生成物が利用者の目的に適合することを保証しません。天災、通信障害、外部サービス（AI生成プロバイダ、決済事業者等）の障害その他運営の責めに帰し得ない事由による損害について、運営は責任を負いません。ただし、消費者契約法その他の法令により運営の責任が制限されない場合は、この限りではありません。",
        ],
      },
      {
        h: "第11条（利用停止・ワークフローの非公開化）",
        p: [
          "本規約への違反が確認された場合、運営はワークフローの非公開化、アカウントの一時停止または削除を行うことがあります。",
        ],
      },
    ],
    en: [
      {
        h: "1. Acceptance",
        p: [
          'These Terms govern use of "AdSurf" (the "Service"), a node-based AI media generation platform operated by Reo Tamai, operating as AdSurf (the "Operator"). By using the Service, you agree to these Terms.',
        ],
      },
      {
        h: "2. The Service",
        p: [
          "The Service lets you build, run, and share workflows that generate images, video, audio, and other media with AI. Using the Service requires an active plan (Starter / Pro / Max). Subscribers can buy extra credit packs.",
        ],
      },
      {
        h: "3. Accounts",
        p: [
          "1. You create an account with Google sign-in or email verification.",
          "2. You are responsible for your account and may not transfer or lend it.",
          "3. Minors need a guardian's consent.",
        ],
      },
      {
        h: "4. Pricing and payment",
        p: [
          "1. Plan prices are the USD prices shown on the pricing page, before tax, billed monthly or annually (12 months at once). Tax is added at checkout.",
          "2. Payment is by credit card, processed by Stripe.",
          "3. Upgrades apply immediately with a prorated difference. Downgrades apply from the next renewal date; the current period is not refunded.",
          "4. Switching from monthly to annual starts immediately with unused time credited; annual to monthly switches when the paid year ends.",
        ],
      },
      {
        h: "5. Credits",
        p: [
          "1. Running generations spends credits. Charges are finalized based on actual usage.",
          "2. If a generation is confirmed failed by the server, every credit it used is returned in full.",
          "3. Credit packs are refundable in full within 7 days of purchase if none of that pack's credits were used, subject to individual review. Once used, packs are non-refundable except where required by law.",
          "4. Subscription refund requests are reviewed individually in accordance with applicable law.",
        ],
      },
      {
        h: "6. Prohibited conduct",
        p: [
          "You may not:",
          "- Generate, upload, or publish content that infringes copyrights, publicity rights, or other third-party rights",
          "- Generate or publish images or video resembling a celebrity or another person without their consent",
          "- Generate or publish content contrary to public order and morality",
          "- Violate the law or use the Service for crime",
          "- Disrupt the Service, attempt unauthorized access, circumvent rate limits, or reverse engineer",
          "- Resell or share access to the Service",
        ],
      },
      {
        h: "7. Publishing workflows and creator rewards",
        p: [
          "1. You may optionally publish your workflows and enable usage-based rewards.",
          "2. Reward terms, calculation, and payout timing follow the in-app notices. Receiving payouts requires Stripe Connect registration and meeting eligibility conditions, including supported countries.",
          "3. Running your own workflow earns no reward.",
        ],
      },
      {
        h: "8. Intellectual property",
        p: ["Intellectual property in the Service itself (software, design, documentation) belongs to the Operator."],
      },
      {
        h: "9. Changes, suspension, termination",
        p: ["The Operator may change, suspend, or terminate the Service as needed."],
      },
      {
        h: "10. Disclaimers",
        p: [
          "The Operator does not warrant uninterrupted operation or that generated content will fit your purpose. The Operator is not liable for damage caused by events beyond its control, including natural disasters, communication failures, or failures of external services (AI generation providers, payment processors, and others), except where applicable law, including consumer protection law, does not permit such a limitation.",
        ],
      },
      {
        h: "11. Suspension and unpublishing",
        p: [
          "If a violation of these Terms is confirmed, the Operator may unpublish workflows and suspend or delete accounts.",
        ],
      },
    ],
  },
  tokusho: {
    ja: [
      ["販売事業者", "Reo Tamai（AdSurf として運営）"],
      ["運営責任者", "Reo Tamai"],
      ["住所", "ご請求いただいた場合には、遅滞なく開示いたします。"],
      ["電話番号", "ご請求いただいた場合には、遅滞なく開示いたします。"],
      ["メールアドレス", "adsurf.support@gmail.com"],
      [
        "販売価格",
        "プランの月額料金と年額一括料金は、公開中の料金表示および購入画面に表示します。年額プランは12か月分を一括で請求し、月換算額を併記します。追加クレジットパックの価格も購入画面に表示します。表示価格は米ドル・税別で、税は購入時に加算されます。",
      ],
      ["追加費用", "インターネット接続にかかる費用はお客様のご負担です。税は購入手続き時に加算されます。"],
      ["支払方法", "クレジットカード（Stripeによる処理）"],
      [
        "支払時期",
        "プランは登録時および各更新日に請求されます。クレジットパックは購入時に請求されます。税は購入手続き時に加算されます。",
      ],
      ["サービスの提供時期", "決済完了後、直ちにご利用いただけます。"],
      [
        "キャンセル・返金",
        "クレジットパック: 購入後7日以内かつ未使用の場合に限り全額返金します（個別確認のうえ対応）。使用後は法令上必要な場合を除き返金できません。プランの解約: 解約手続きの確認後は更新が停止し、お支払い済みの期間の終了日までご利用いただけます。期間の途中で解約された場合でも、お支払い済み期間分の一部返金は行いません。サブスクリプションの返金申請は、適用される法令に従い個別に確認します。サーバーで失敗が確定した生成に使用されたクレジットは自動的に返却されます。プランのアップグレードは差額の支払い後ただちに有効になり、ダウングレードは次の更新時から適用されます。",
      ],
    ],
    en: [
      ["Business operator", "Reo Tamai, operating as AdSurf"],
      ["Representative", "Reo Tamai"],
      ["Address", "Provided without delay upon request."],
      ["Phone", "Provided without delay upon request."],
      ["Email", "adsurf.support@gmail.com"],
      [
        "Prices",
        "Monthly subscription prices and annual upfront charges are shown on the public pricing page and purchase screen. Annual plans are billed upfront for 12 months and include a monthly equivalent. Credit pack prices are shown on the purchase screen. Prices are in USD before tax; applicable tax is added at purchase.",
      ],
      ["Additional costs", "Your own internet connection costs. Tax is added at checkout."],
      ["Payment method", "Credit card (processed by Stripe)"],
      [
        "Payment timing",
        "Plans are charged at registration and each renewal. Credit packs are charged at purchase. Tax is added at checkout.",
      ],
      ["Service availability", "Immediately after payment completes."],
      [
        "Cancellation and refunds",
        "Credit packs: full refund within 7 days of purchase if none of the pack's credits were used (individual review); after any use, no refund except where required by law. Plan cancellation: after you confirm cancellation, renewal stops and you keep access until the end of the paid period. No partial refund is given for the unused part of a paid period. Subscription refund requests are reviewed individually in accordance with applicable law. Credits used by a generation confirmed failed by the server are returned automatically. Plan upgrades take effect immediately after the price difference is paid; downgrades apply from the next renewal.",
      ],
    ],
  },
  privacy: {
    ja: [
      {
        h: "1. 事業者・連絡先",
        p: [
          "本ポリシーは、Reo Tamai（AdSurf として運営）が提供する「AdSurf」における個人情報の取り扱いを定めるものです。連絡先: adsurf.support@gmail.com",
        ],
      },
      {
        h: "2. 取得する情報",
        p: [
          "- アカウント情報: 氏名、メールアドレス、Googleログインで提供されるプロフィール情報",
          "- 決済情報: 決済はStripeに委託しており、カード番号はAdSurfで保持しません",
          "- コンテンツ: アップロードされた素材、生成された画像・動画・音声等、ワークフローの内容",
          "- 利用情報: 生成履歴、クレジットの付与・消費履歴、プラン・決済状況",
          "- 技術情報: アクセスログ、IPアドレス、ブラウザ・デバイス情報、ブラウザ内の設定保存（言語設定等）",
        ],
      },
      {
        h: "3. 利用目的",
        p: [
          "- 本サービスの提供・認証・アカウント管理",
          "- 課金・決済・返金処理、クリエイター報酬の支払い",
          "- お問い合わせへの対応",
          "- 不正利用の防止とセキュリティの確保",
          "- サービスの品質改善",
          "- 法令に基づく対応",
        ],
      },
      {
        h: "4. 第三者への提供・業務委託",
        p: [
          "本サービスは以下の事業者に処理を委託し、目的の達成に必要な範囲で情報を送信します。これらの事業者のサーバーは国外に所在する場合があります。",
          "- Stripe（決済処理、クリエイター報酬の支払い）",
          "- AI生成サービス提供事業者（AI生成の処理のため、プロンプト・素材等を送信）",
          "- Google（アカウント認証）",
          "- Google Analytics・Microsoft Clarity（利用状況の分析のため、閲覧・操作情報を送信）",
          "- Meta・TikTok・Google（広告の効果測定のため、広告実施時に、登録・購入等のイベントとハッシュ化した識別子・広告クリックIDを送信）",
          "- Resend（メール送信）",
          "- Cloudflare（ホスティング・コンテンツ保存）",
          "上記以外で、法令に基づく場合を除き、本人の同意なく個人情報を第三者に提供しません。",
        ],
      },
      {
        h: "5. 保管と削除",
        p: [
          "- アップロード素材と生成物は、プランの保存容量の範囲で保管されます。容量を超えた場合、古いファイルから順に削除されます。",
        ],
      },
      {
        h: "6. 開示・訂正・削除の請求",
        p: [
          "個人情報の開示、訂正、削除、利用停止等をご希望の場合は、adsurf.support@gmail.com までご連絡ください。本人確認のうえ、適用される法令に従って対応します。",
        ],
      },
      {
        h: "7. 個人データの安全管理措置",
        p: [
          "個人データの安全管理のために、次の措置を講じています。",
          "- 決済情報の取扱い: 決済はStripeに委託しており、カード番号はAdSurfで保持しません。",
          "- 決済事業者からの通知の確認: Stripeからの通知は、署名を検証したうえで処理します。",
          "- 素材・生成物へのアクセス管理: アップロード素材と生成物の配信時に、閲覧権限を確認します。",
          "- 外的環境の把握: 事業者はカナダにおいて個人データを取り扱います。委託先のサーバーは、米国を含む日本国外にある場合があります。",
        ],
      },
      {
        h: "8. 苦情の申出先",
        p: [
          "個人情報の取扱いに関する苦情の申出先: adsurf.support@gmail.com",
          "事業者の住所は、ご請求いただいた場合には、遅滞なく開示いたします。",
        ],
      },
    ],
    en: [
      {
        h: "1. Operator and contact",
        p: [
          'This policy describes how "AdSurf", operated by Reo Tamai, operating as AdSurf, handles personal information. Contact: adsurf.support@gmail.com',
        ],
      },
      {
        h: "2. Information collected",
        p: [
          "- Account information: name, email address, profile information provided through Google sign-in",
          "- Payment information: payments are processed by Stripe; AdSurf does not store card numbers",
          "- Content: uploaded materials, generated images, video, audio, and workflow contents",
          "- Usage information: generation history, credit grant and spend history, plan and payment status",
          "- Technical information: access logs, IP address, browser and device information and in-browser settings storage (such as language preference)",
        ],
      },
      {
        h: "3. Purposes of use",
        p: [
          "- Providing the Service, authentication, and account management",
          "- Billing, payment, refunds, and creator reward payouts",
          "- Responding to inquiries",
          "- Preventing abuse and ensuring security",
          "- Improving service quality",
          "- Compliance with law",
        ],
      },
      {
        h: "4. Third-party processing",
        p: [
          "The Service uses the following processors and sends them information as needed for those purposes. Their servers may be located outside Japan.",
          "- Stripe (payment processing, creator reward payouts)",
          "- AI generation service providers (prompts and materials are sent for processing)",
          "- Google (account authentication)",
          "- Google Analytics and Microsoft Clarity (usage analytics; browsing and interaction data)",
          "- Meta, TikTok, and Google (ad conversion measurement; when ads run, events such as sign-up and purchase are sent with hashed identifiers and ad click IDs)",
          "- Resend (email delivery)",
          "- Cloudflare (hosting and content storage)",
          "Except as required by law, personal information is not shared with third parties without consent.",
        ],
      },
      {
        h: "5. Storage and deletion",
        p: [
          "- Uploaded materials and generated content are stored within your plan's storage limit. When the limit is exceeded, older files are deleted first.",
        ],
      },
      {
        h: "6. Requests for access, correction, deletion",
        p: [
          "To request disclosure, correction, deletion or cessation of use of your personal information, contact adsurf.support@gmail.com. Requests are handled as required by applicable law, after identity verification.",
        ],
      },
      {
        h: "7. Security measures for personal data",
        p: [
          "We take the following measures to keep personal data secure.",
          "- Payment information: payments are processed by Stripe and AdSurf does not store card numbers.",
          "- Verification of payment notices: notices from Stripe are processed only after their signature is verified.",
          "- Access control for materials and outputs: access permission is checked when uploaded materials and generated outputs are served.",
          "- Foreign-environment awareness: the operator handles personal data in Canada. Processor servers may be located outside Japan, including in the United States.",
        ],
      },
      {
        h: "8. Complaints",
        p: [
          "Complaints about the handling of personal information: adsurf.support@gmail.com",
          "The operator's address is provided without delay upon request.",
        ],
      },
    ],
  },
} as const;
