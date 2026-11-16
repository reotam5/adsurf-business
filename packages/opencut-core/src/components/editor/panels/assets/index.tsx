"use client";

import { Separator } from "../../../ui/separator.js";
import { type Tab, useAssetsPanelStore } from "./assets-panel-store.js";
import { TabBar } from "./tabbar.js";
import { Captions } from "../../../../subtitles/components/assets-view.js";
import { MediaView } from "./views/assets.js";
import { SettingsView } from "./views/settings/index.js";
import { SoundsView } from "../../../../sounds/components/assets-view.js";
import { StickersView } from "../../../../stickers/components/assets-view.js";
import { TextView } from "../../../../text/components/assets-view.js";
import { EffectsView } from "../../../../effects/components/assets-view.js";
import { TransitionsView } from "../../../../transitions/components/assets-view.js";
import { AdjustmentsView } from "../../../../filters/components/assets-view.js";

export function AssetsPanel() {
	const { activeTab } = useAssetsPanelStore();

	const viewMap: Record<Tab, React.ReactNode> = {
		media: <MediaView />,
		sounds: <SoundsView />,
		text: <TextView />,
		stickers: <StickersView />,
		effects: <EffectsView />,
		transitions: <TransitionsView />,
		captions: <Captions />,
		adjustment: <AdjustmentsView />,
		settings: <SettingsView />,
	};

	return (
		<div className="panel bg-background flex h-full rounded-sm border overflow-hidden">
			<TabBar />
			<Separator orientation="vertical" />
			<div className="flex-1 overflow-hidden">{viewMap[activeTab]}</div>
		</div>
	);
}
