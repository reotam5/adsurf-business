import sharp from'sharp';
// Exact original prop-template geometry. Each input is a separately reviewed
// view; composing it never infers coverage or approves its identity.
export async function composePropSheet(views:{hero:Buffer;front:Buffer;side:Buffer;back:Buffer;detail:Buffer;scale:Buffer},width=1376,height=768,gutter=4){
 if(!Number.isInteger(width)||!Number.isInteger(height)||width<640||height<360)throw Error('Invalid sheet size');
 const left=Math.floor((width-gutter*2)/2),middle=Math.floor((width-gutter*2-left)/2),right=width-gutter*2-left-middle;
 const middleTop=Math.floor((height-gutter*2)/3),middleBottom=height-gutter*2-middleTop*2,rightTop=Math.floor((height-gutter)/2);
 const slots=[{key:'hero',x:0,y:0,w:left,h:height},{key:'front',x:left+gutter,y:0,w:middle,h:middleTop},{key:'side',x:left+gutter,y:middleTop+gutter,w:middle,h:middleTop},{key:'back',x:left+gutter,y:2*(middleTop+gutter),w:middle,h:middleBottom},{key:'detail',x:left+middle+2*gutter,y:0,w:right,h:rightTop},{key:'scale',x:left+middle+2*gutter,y:rightTop+gutter,w:right,h:height-rightTop-gutter}] as const;
 const panels=await Promise.all(slots.map(async s=>({input:await sharp(views[s.key]).resize(s.w,s.h,{fit:'contain',background:'#ffffff'}).png().toBuffer(),left:s.x,top:s.y})));
 return sharp({create:{width,height,channels:3,background:'#ffffff'}}).composite(panels).png().toBuffer();
}
