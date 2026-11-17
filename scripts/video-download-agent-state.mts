export async function openBrowserJob<Page extends {close():Promise<void>},Job>(
 context:{newPage():Promise<Page>},claim:()=>Promise<Job|undefined>,
):Promise<{page:Page;job:Job}|undefined>{
 // Do not consume queued jobs while the browser is unavailable.
 const page=await context.newPage();
 try{
  const job=await claim();
  if(job)return {page,job};
 }catch(error){await page.close().catch(()=>undefined);throw error;}
 await page.close().catch(()=>undefined);
}

export async function requeueOnBrowserDisconnect(error:unknown,connected:boolean,release:()=>Promise<unknown>){
 const message=error instanceof Error?error.message:String(error);
 if(connected&&!/Target (?:page, context or browser|closed)|(?:browser|context|connection).*(?:closed|disconnected)/i.test(message))return false;
 await release();
 return true;
}
