import sharp from 'sharp';
// Compose six already-reviewed directional views. Layout is deterministic;
// this function makes no claim about spatial correctness of the source views.
export async function composeLocationSheet(views:Buffer[],options:{cellWidth?:number;gutter?:number}={}){
 if(views.length!==6)throw new Error('Location sheet needs exactly six reviewed views');
 const width=options.cellWidth??640,gutter=options.gutter??4,height=Math.round(width*9/16);
 if(width<160||width>1600||gutter<1||gutter>20)throw new Error('Invalid location sheet layout');
 const panels=await Promise.all(views.map(async(input,index)=>({input:await sharp(input).rotate().resize(width,height,{fit:'cover',position:'centre'}).png().toBuffer(),left:(index%3)*(width+gutter),top:Math.floor(index/3)*(height+gutter)})));
 return sharp({create:{width:width*3+gutter*2,height:height*2+gutter,channels:3,background:'#ffffff'}}).composite(panels).png().toBuffer();
}
