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

export async function validateLocationGrid(input:Buffer){
 const{data,info}=await sharp(input).removeAlpha().raw().toBuffer({resolveWithObject:true});
 const white=(x:number,y:number)=>{const i=(y*info.width+x)*info.channels;return data[i]>=240&&data[i+1]>=240&&data[i+2]>=240};
 const vertical=(fraction:number)=>{let best=0;const center=Math.round(info.width*fraction);for(let x=Math.max(0,center-6);x<Math.min(info.width,center+7);x++){let count=0,total=0;for(let y=10;y<info.height-10;y++){if(Math.abs(y-info.height/2)<8)continue;total++;if(white(x,y))count++}best=Math.max(best,count/total)}return best};
 const horizontal=()=>{let best=0;const center=Math.round(info.height/2);for(let y=center-6;y<center+7;y++){let count=0;for(let x=10;x<info.width-10;x++)if(white(x,y))count++;best=Math.max(best,count/(info.width-20))}return best};
 const scores=[vertical(1/3),vertical(2/3),horizontal()];return{passed:scores.every(s=>s>.92),scores};
}
