// Source-qualified display metadata only. Never used for admission.
import type {CapabilityContract} from "./capability-contract.js";
const limits:Record<string,Record<string,NonNullable<CapabilityContract["roles"][number]["documentedInputLimit"]>>>={
  "veo-3.1-lite": {
    "frames": {
      "maxCount": 2,
      "sources": [
        "https://docs.kie.ai/veo3-api/generate-veo-3-video"
      ]
    },
    "reference_images": {
      "maxCount": 3,
      "sources": [
        "https://docs.kie.ai/veo3-api/generate-veo-3-video"
      ]
    }
  },
  "veo-3.1-fast": {
    "frames": {
      "maxCount": 2,
      "sources": [
        "https://docs.kie.ai/veo3-api/generate-veo-3-video"
      ]
    },
    "reference_images": {
      "maxCount": 3,
      "sources": [
        "https://docs.kie.ai/veo3-api/generate-veo-3-video"
      ]
    }
  },
  "veo-3.1-quality": {
    "frames": {
      "maxCount": 2,
      "sources": [
        "https://docs.kie.ai/veo3-api/generate-veo-3-video"
      ]
    }
  },
  "grok-imagine-video-1-5-preview": {
    "reference_images": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/grok-imagine/1-5-preview"
      ]
    },
    "first_frame": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/grok-imagine/1-5-preview"
      ]
    },
    "last_frame": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/grok-imagine/1-5-preview"
      ]
    },
    "loop_frame": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/grok-imagine/1-5-preview"
      ]
    },
    "keyframes": {
      "maxCount": 4,
      "sources": [
        "https://docs.kie.ai/market/grok-imagine/1-5-preview"
      ]
    }
  },
  "kling-3.0": {
    "frames": {
      "maxCount": 2,
      "sources": [
        "https://docs.kie.ai/market/kling/kling-3-0"
      ]
    },
    "shots": {
      "maxCount": 5,
      "sources": [
        "https://docs.kie.ai/market/kling/kling-3-0"
      ]
    },
    "elements": {
      "maxCount": 3,
      "sources": [
        "https://docs.kie.ai/market/kling/kling-3-0"
      ]
    }
  },
  "kling-3.0-omni": {
    "frames": {
      "maxCount": 2,
      "sources": [
        "https://docs.kie.ai/market/kling/v3-omni-image-to-video",
        "https://docs.kie.ai/market/kling/v3-omni-reference-to-video",
        "https://docs.kie.ai/market/kling/v3-omni-text-to-video"
      ]
    },
    "shots": {
      "maxCount": 6,
      "sources": [
        "https://docs.kie.ai/market/kling/v3-omni-image-to-video",
        "https://docs.kie.ai/market/kling/v3-omni-reference-to-video",
        "https://docs.kie.ai/market/kling/v3-omni-text-to-video"
      ]
    },
    "reference_images": {
      "maxCount": 7,
      "sources": [
        "https://docs.kie.ai/market/kling/v3-omni-image-to-video",
        "https://docs.kie.ai/market/kling/v3-omni-reference-to-video",
        "https://docs.kie.ai/market/kling/v3-omni-text-to-video"
      ]
    },
    "reference_videos": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/kling/v3-omni-image-to-video",
        "https://docs.kie.ai/market/kling/v3-omni-reference-to-video",
        "https://docs.kie.ai/market/kling/v3-omni-text-to-video"
      ]
    },
    "elements": {
      "maxCount": 7,
      "sources": [
        "https://docs.kie.ai/market/kling/v3-omni-image-to-video",
        "https://docs.kie.ai/market/kling/v3-omni-reference-to-video",
        "https://docs.kie.ai/market/kling/v3-omni-text-to-video"
      ]
    }
  },
  "kling-4.0": {
    "first_frame": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/kling/v4-keyframe-to-video",
        "https://docs.kie.ai/market/kling/v4-reference-to-video"
      ]
    },
    "middle_frames": {
      "maxCount": 8,
      "sources": [
        "https://docs.kie.ai/market/kling/v4-keyframe-to-video",
        "https://docs.kie.ai/market/kling/v4-reference-to-video"
      ]
    },
    "last_frame": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/kling/v4-keyframe-to-video",
        "https://docs.kie.ai/market/kling/v4-reference-to-video"
      ]
    },
    "reference_images": {
      "maxCount": 10,
      "sources": [
        "https://docs.kie.ai/market/kling/v4-keyframe-to-video",
        "https://docs.kie.ai/market/kling/v4-reference-to-video"
      ]
    },
    "reference_videos": {
      "maxCount": 5,
      "sources": [
        "https://docs.kie.ai/market/kling/v4-keyframe-to-video",
        "https://docs.kie.ai/market/kling/v4-reference-to-video"
      ]
    },
    "elements": {
      "maxCount": 7,
      "sources": [
        "https://docs.kie.ai/market/kling/v4-keyframe-to-video",
        "https://docs.kie.ai/market/kling/v4-reference-to-video"
      ]
    },
    "voices": {
      "maxCount": 3,
      "sources": [
        "https://docs.kie.ai/market/kling/v4-keyframe-to-video",
        "https://docs.kie.ai/market/kling/v4-reference-to-video"
      ]
    }
  },
  "kling-4.0-flash": {
    "first_frame": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/kling/v4-flash-keyframe-to-video",
        "https://docs.kie.ai/market/kling/v4-flash-reference-to-video"
      ]
    },
    "reference_images": {
      "maxCount": 10,
      "sources": [
        "https://docs.kie.ai/market/kling/v4-flash-keyframe-to-video",
        "https://docs.kie.ai/market/kling/v4-flash-reference-to-video"
      ]
    },
    "reference_videos": {
      "maxCount": 5,
      "sources": [
        "https://docs.kie.ai/market/kling/v4-flash-keyframe-to-video",
        "https://docs.kie.ai/market/kling/v4-flash-reference-to-video"
      ]
    },
    "elements": {
      "maxCount": 7,
      "sources": [
        "https://docs.kie.ai/market/kling/v4-flash-keyframe-to-video",
        "https://docs.kie.ai/market/kling/v4-flash-reference-to-video"
      ]
    }
  },
  "wan-2.7": {
    "first_frame": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/wan/2-7-image-to-video",
        "https://docs.kie.ai/market/wan/2-7-r2v",
        "https://docs.kie.ai/market/wan/2-7-text-to-video"
      ]
    },
    "last_frame": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/wan/2-7-image-to-video",
        "https://docs.kie.ai/market/wan/2-7-r2v",
        "https://docs.kie.ai/market/wan/2-7-text-to-video"
      ]
    },
    "first_clip": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/wan/2-7-image-to-video",
        "https://docs.kie.ai/market/wan/2-7-r2v",
        "https://docs.kie.ai/market/wan/2-7-text-to-video"
      ]
    },
    "reference_audio": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/wan/2-7-image-to-video",
        "https://docs.kie.ai/market/wan/2-7-r2v",
        "https://docs.kie.ai/market/wan/2-7-text-to-video"
      ]
    },
    "reference_images": {
      "maxCount": 5,
      "sources": [
        "https://docs.kie.ai/market/wan/2-7-image-to-video",
        "https://docs.kie.ai/market/wan/2-7-r2v",
        "https://docs.kie.ai/market/wan/2-7-text-to-video"
      ]
    },
    "reference_videos": {
      "maxCount": 5,
      "sources": [
        "https://docs.kie.ai/market/wan/2-7-image-to-video",
        "https://docs.kie.ai/market/wan/2-7-r2v",
        "https://docs.kie.ai/market/wan/2-7-text-to-video"
      ]
    }
  },
  "wan-3.0": {
    "first_frame": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/wan/3-0-video"
      ]
    },
    "last_frame": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/wan/3-0-video"
      ]
    },
    "reference_images": {
      "maxCount": 10,
      "sources": [
        "https://docs.kie.ai/market/wan/3-0-video"
      ]
    },
    "reference_videos": {
      "maxCount": 5,
      "sources": [
        "https://docs.kie.ai/market/wan/3-0-video"
      ]
    },
    "reference_audio": {
      "maxCount": 5,
      "sources": [
        "https://docs.kie.ai/market/wan/3-0-video"
      ]
    },
    "reference_documents": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/wan/3-0-video"
      ]
    },
    "reference_links": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/wan/3-0-video"
      ]
    }
  },
  "wan-3.0-prime": {
    "first_frame": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/wan/3-0-video-prime"
      ]
    },
    "last_frame": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/wan/3-0-video-prime"
      ]
    },
    "reference_images": {
      "maxCount": 10,
      "sources": [
        "https://docs.kie.ai/market/wan/3-0-video-prime"
      ]
    },
    "reference_videos": {
      "maxCount": 5,
      "sources": [
        "https://docs.kie.ai/market/wan/3-0-video-prime"
      ]
    },
    "reference_audio": {
      "maxCount": 5,
      "sources": [
        "https://docs.kie.ai/market/wan/3-0-video-prime"
      ]
    },
    "reference_documents": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/wan/3-0-video-prime"
      ]
    },
    "reference_links": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/wan/3-0-video-prime"
      ]
    }
  },
  "omnihuman-1-5": {
    "reference_images": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/omnihuman-1-5"
      ]
    },
    "masks": {
      "maxCount": 5,
      "sources": [
        "https://docs.kie.ai/market/omnihuman-1-5"
      ]
    },
    "reference_audio": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/omnihuman-1-5"
      ]
    }
  },
  "gemini-omni-video": {
    "reference_images": {
      "maxCount": 7,
      "sources": [
        "https://docs.kie.ai/market/gemini-omni-video"
      ]
    },
    "registered_voices": {
      "maxCount": 3,
      "sources": [
        "https://docs.kie.ai/market/gemini-omni-video"
      ]
    },
    "registered_characters": {
      "maxCount": 3,
      "sources": [
        "https://docs.kie.ai/market/gemini-omni-video"
      ]
    },
    "reference_videos": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/gemini-omni-video"
      ]
    }
  },
  "gemini-omni-flash-1-1": {
    "reference_images": {
      "maxCount": 7,
      "sources": [
        "https://docs.kie.ai/market/google/gemini-omni-flash-1-1"
      ]
    },
    "first_frame": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/google/gemini-omni-flash-1-1"
      ]
    },
    "last_frame": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/google/gemini-omni-flash-1-1"
      ]
    },
    "registered_voices": {
      "maxCount": 3,
      "sources": [
        "https://docs.kie.ai/market/google/gemini-omni-flash-1-1"
      ]
    },
    "registered_characters": {
      "maxCount": 3,
      "sources": [
        "https://docs.kie.ai/market/google/gemini-omni-flash-1-1"
      ]
    },
    "reference_videos": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/google/gemini-omni-flash-1-1"
      ]
    }
  },
  "gemini-omni-flash-1-2": {
    "reference_images": {
      "maxCount": 6,
      "sources": [
        "https://docs.kie.ai/market/google/gemini-omni-flash-1-2"
      ]
    },
    "first_frame": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/google/gemini-omni-flash-1-2"
      ]
    },
    "last_frame": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/google/gemini-omni-flash-1-2"
      ]
    },
    "reference_videos": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/google/gemini-omni-flash-1-2"
      ]
    }
  },
  "qwen2-1": {
    "reference_images": {
      "maxCount": 10,
      "sources": [
        "https://docs.kie.ai/market/qwen2-1/image-to-image",
        "https://docs.kie.ai/market/qwen2-1/text-to-image"
      ]
    },
    "mask": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/qwen2-1/image-to-image",
        "https://docs.kie.ai/market/qwen2-1/text-to-image"
      ]
    }
  },
  "qwen": {
    "reference_images": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/qwen/image-to-image",
        "https://docs.kie.ai/market/qwen/text-to-image"
      ]
    }
  },
  "gpt-image-2": {
    "reference_images": {
      "maxCount": 16,
      "sources": [
        "https://docs.kie.ai/market/gpt/gpt-image-2-image-to-image",
        "https://docs.kie.ai/market/gpt/gpt-image-2-text-to-image"
      ]
    }
  },
  "gpt-image-2-6-economy": {
    "reference_images": {
      "maxCount": 16,
      "sources": [
        "https://docs.kie.ai/market/gpt/gpt-image-2-6-economy-image-to-image",
        "https://docs.kie.ai/market/gpt/gpt-image-2-6-economy-text-to-image"
      ]
    }
  },
  "gpt-image-2-6-flare": {
    "reference_images": {
      "maxCount": 16,
      "sources": [
        "https://docs.kie.ai/market/gpt/gpt-image-2-6-flare-image-to-image",
        "https://docs.kie.ai/market/gpt/gpt-image-2-6-flare-text-to-image"
      ]
    },
    "mask": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/gpt/gpt-image-2-6-flare-image-to-image",
        "https://docs.kie.ai/market/gpt/gpt-image-2-6-flare-text-to-image"
      ]
    }
  },
  "gpt-image-2-6-sunburst": {
    "reference_images": {
      "maxCount": 16,
      "sources": [
        "https://docs.kie.ai/market/gpt/gpt-image-2-6-sunburst-image-to-image",
        "https://docs.kie.ai/market/gpt/gpt-image-2-6-sunburst-text-to-image"
      ]
    },
    "mask": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/gpt/gpt-image-2-6-sunburst-image-to-image",
        "https://docs.kie.ai/market/gpt/gpt-image-2-6-sunburst-text-to-image"
      ]
    }
  },
  "ideogram-character-remix": {
    "source_image": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/ideogram/character-remix"
      ]
    },
    "reference_images": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/ideogram/character-remix"
      ]
    },
    "extra_images": {
      "maxCount": 5,
      "sources": [
        "https://docs.kie.ai/market/ideogram/character-remix"
      ]
    },
    "reference_mask": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/ideogram/character-remix"
      ]
    }
  },
  "wan-2-7-image": {
    "reference_images": {
      "maxCount": 9,
      "sources": [
        "https://docs.kie.ai/market/wan/2-7-image"
      ]
    }
  },
  "wan-2-7-image-pro": {
    "reference_images": {
      "maxCount": 9,
      "sources": [
        "https://docs.kie.ai/market/wan/2-7-image-pro"
      ]
    }
  },
  "flux-3-klein-edit-image": {
    "reference_images": {
      "maxCount": 10,
      "sources": [
        "https://docs.kie.ai/market/flux3/klein-edit-image",
        "https://docs.kie.ai/market/flux3/klein-text-to-image"
      ]
    }
  },
  "runway": {
    "first_frame": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/runway-api/generate-ai-video"
      ]
    }
  },
  "pixverse-v6": {
    "frames": {
      "maxCount": 2,
      "sources": [
        "https://docs.kie.ai/market/pixverse/image-to-video",
        "https://docs.kie.ai/market/pixverse/reference-to-video",
        "https://docs.kie.ai/market/pixverse/text-to-video"
      ]
    },
    "reference_images": {
      "maxCount": 7,
      "sources": [
        "https://docs.kie.ai/market/pixverse/image-to-video",
        "https://docs.kie.ai/market/pixverse/reference-to-video",
        "https://docs.kie.ai/market/pixverse/text-to-video"
      ]
    }
  },
  "pixverse-v6-max": {
    "frames": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/market/pixverse/v6-max-image-to-video",
        "https://docs.kie.ai/market/pixverse/v6-max-text-to-video"
      ]
    }
  },
  "gemini-3-8-flash": {
    "images": {
      "sources": [
        "https://docs.kie.ai/market/gemini/gemini-3-8-flash-openai"
      ]
    },
    "videos": {
      "sources": [
        "https://docs.kie.ai/market/gemini/gemini-3-8-flash-openai"
      ]
    },
    "audios": {
      "sources": [
        "https://docs.kie.ai/market/gemini/gemini-3-8-flash-openai"
      ]
    },
    "documents": {
      "sources": [
        "https://docs.kie.ai/market/gemini/gemini-3-8-flash-openai"
      ]
    }
  },
  "gemini-4-argon": {
    "images": {
      "sources": [
        "https://docs.kie.ai/market/gemini/gemini-4-argon-openai"
      ]
    },
    "videos": {
      "sources": [
        "https://docs.kie.ai/market/gemini/gemini-4-argon-openai"
      ]
    },
    "audios": {
      "sources": [
        "https://docs.kie.ai/market/gemini/gemini-4-argon-openai"
      ]
    },
    "documents": {
      "sources": [
        "https://docs.kie.ai/market/gemini/gemini-4-argon-openai"
      ]
    }
  },
  "ai-music-api/generate": {
    "reference_images": {
      "maxCount": 5,
      "sources": [
        "https://docs.kie.ai/suno-api/generate-music"
      ]
    },
    "reference_videos": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/suno-api/generate-music"
      ]
    },
    "reference_audio": {
      "sources": [
        "https://docs.kie.ai/suno-api/generate-music"
      ]
    },
    "reference_midi": {
      "maxCount": 1,
      "sources": [
        "https://docs.kie.ai/suno-api/generate-music"
      ]
    }
  },
  "elevenlabs/text-to-speech-turbo-2-5": {}
};
const conditions:Record<string,Record<string,string>>={"kling-3.0": {"frames": "単一ショットは最初と最後の2枚。マルチショットは最初の1枚。"}, "kling-3.0-omni": {"frames": "画像から生成は最初の1枚、または最初と最後の2枚。", "elements": "画像から生成は最大3。テキストから生成で画像主体のみなら最大7。参照動画・主体の種類との組合せで変わります。", "reference_images": "参照動画なし・画像主体のみは画像と主体の合計7。動画主体を含むと合計4。参照動画ありでは種類との組合せで変わります。"}, "kling-4.0": {"elements": "主体は最大7。そのうち動画主体は最大3。"}, "wan-2.7": {"reference_images": "参照画像と参照動画の合計は最大5。", "reference_videos": "参照画像と参照動画の合計は最大5。"}, "gemini-omni-video": {"reference_images": "画像 + 動画×2 + キャラクター枠の合計7以内。キャラクターは登録画像数により1または2枠。", "registered_characters": "最大3。画像 + 動画×2 + キャラクター枠の合計7以内。キャラクターは登録画像数により1または2枠。"}, "gemini-omni-flash-1-1": {"reference_images": "画像 + 動画×2 + キャラクター枠の合計7以内。最初のフレームとは併用不可。", "registered_characters": "最大3。画像 + 動画×2 + キャラクター枠の合計7以内。最初のフレームとは併用不可。"}, "gemini-omni-flash-1-2": {"reference_images": "参照画像は最大6。最初・最後のフレームとは併用不可。"}};
export function withDocumentedInputLimits(modelId:string,contract:CapabilityContract):CapabilityContract {
 const roles=limits[modelId];if(!roles)return contract;
 return {...contract,roles:contract.roles.map(role=>({...role,documentedInputLimit:role.documentedInputLimit||roles[role.role]?{...roles[role.role],...role.documentedInputLimit,...(conditions[modelId]?.[role.role]?{conditional:true,condition:conditions[modelId][role.role]}:{})}:undefined}))};
}
