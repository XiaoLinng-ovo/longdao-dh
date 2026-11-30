import {sweepReferenceVideoTemps} from '../apps/server/src/infrastructure/reference-video-temp.js';

const args=process.argv.slice(2);
if(args.length>1||args.length===1&&args[0]!=='--apply'){
  console.error('Usage: node --import tsx scripts/cleanup-reference-video-temps.mts [--apply]');process.exitCode=2;
}else{
  try{
    const report=await sweepReferenceVideoTemps({apply:args[0]==='--apply'});console.log(JSON.stringify(report));
    if(report.failed||report.ambiguous||report.unmanaged)process.exitCode=1;
  }catch{console.error('REFERENCE_VIDEO_TEMP_CLEANUP_FAILED');process.exitCode=1;}
}
