import {Composition,registerRoot} from 'remotion';
import {StudioComposition,timelineFrames,type StudioCompositionProps} from '../studio-composition';
const defaultProps:StudioCompositionProps={timeline:{width:1080,height:1920,fps:30,segments:[],overlays:[],music:null},sources:{}};
function Root(){return <Composition id="AdSurf" component={StudioComposition} width={1080} height={1920} fps={30} durationInFrames={1} defaultProps={defaultProps} calculateMetadata={({props})=>({width:props.timeline.width,height:props.timeline.height,fps:props.timeline.fps,durationInFrames:timelineFrames(props.timeline)})}/>}
registerRoot(Root);
