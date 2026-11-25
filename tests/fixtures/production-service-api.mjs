import {createServer} from 'node:http';
const server=createServer((req,res)=>{
  if(req.url==='/__fixture/crash'){res.end('fixture exit');setTimeout(()=>process.exit(21),20);return;}
  res.setHeader('content-type','application/json');res.end(JSON.stringify({data:{status:'healthy',database:'connected',release:process.env.PUBLIC_TEST_RELEASE,capabilities:{productImageUpload:true,dynamicPublicOrigin:true}}}));
});
server.listen(Number(process.env.PORT),'127.0.0.1');
process.on('message',message=>{if(message.type==='public-test:shutdown')server.close(()=>process.exit());});
