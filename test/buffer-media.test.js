import test from 'node:test';
import assert from 'node:assert/strict';
import { uploadBufferMedia, validateBufferMedia } from '../server/buffer-media.js';
import { createBufferOperations } from '../server/buffer-operations.js';
import { ORGANIZATIONS_QUERY, CHANNELS_QUERY, CREATE_POST_MUTATION } from '../server/buffer-internals.js';
const jpeg=Buffer.from([255,216,255,10]);
const mp4=Buffer.from([0,0,0,20,102,116,121,112,105,115,111,109]);
const base={organizationId:'org-1',filename:'imagem.jpg',kind:'image',bytes:jpeg};
test('upload verifies bytes and uses Buffer tus without creating a post',async()=>{
 let request;
 const result=await uploadBufferMedia(base,{graphQL:async q=>{assert.equal(q,ORGANIZATIONS_QUERY);return {account:{organizations:[{id:'org-1'}]}}},accessToken:async()=> 'test-token',fetchImpl:async(url,options)=>{request={url,options};return {status:201,json:async()=>({id:'asset-1',type:'image',status:'ready'})}}});
 assert.deepEqual(result,{asset:{id:'asset-1',kind:'image'},integrity:{sha256:'aa42530d180d6d5746a54255fa726e9379e203d9946e3dcd64c392285011a452',mimeType:'image/jpeg',byteLength:jpeg.length}});
 assert.equal(request.url,'https://uploads.buffer.com/uploads');assert.equal(request.options.method,'POST');assert.equal(request.options.headers['Tus-Resumable'],'1.0.0');assert.equal(request.options.redirect,'error');assert.deepEqual(request.options.body,jpeg);
});
test('upload fails closed for invalid media, unknown organization and unready assets',async()=>{
 assert.throws(()=>validateBufferMedia({...base,bytes:Buffer.from('fake')}),{name:'BufferInvalidInputError'});
 assert.throws(()=>validateBufferMedia({...base,filename:'evil.mp4',kind:'video'}),{name:'BufferInvalidInputError'});
 assert.doesNotThrow(()=>validateBufferMedia({...base,filename:'clip.mp4',kind:'video',bytes:mp4}));
 let calls=0;const noNetwork=async()=>{calls++;throw Error('unexpected network')};
 await assert.rejects(uploadBufferMedia(base,{graphQL:async()=>({account:{organizations:[]}}),accessToken:noNetwork,fetchImpl:noNetwork}),{name:'BufferChannelNotFoundError'});assert.equal(calls,0);
 await assert.rejects(uploadBufferMedia(base,{graphQL:async()=>({account:{organizations:[{id:'org-1'}]}}),accessToken:async()=> 'test-token',fetchImpl:async()=>({status:201,json:async()=>({id:'asset-1',type:'image',status:'processing'})})}),{name:'BufferSchemaError'});
});
test('Instagram asset shape, reel metadata and schedule restrictions',async()=>{
 let writes=[];let channel={id:'ch-1',service:'instagram',type:'business',hasActiveMemberDevice:true};
 const operations=createBufferOperations({requireConfigured(){},clock:()=>Date.now(),graphQL:async(q,v)=>{
 if(q===ORGANIZATIONS_QUERY)return {account:{organizations:[{id:'org-1'}]}};
 if(q===CHANNELS_QUERY)return {channels:[channel]};
 if(q===CREATE_POST_MUTATION){writes.push(v.input);return {createPost:{post:{id:'post-1',text:v.input.text,dueAt:null}}}};
 throw Error('unexpected query');}});
 const input={organizationId:'org-1',channelId:'ch-1',text:'Teste',mode:'addToQueue',schedulingType:'automatic'};
 await assert.rejects(operations.createPost(input),{name:'BufferInvalidInputError'});assert.equal(writes.length,0);
 for(const kind of ['image','video']){await operations.createPost({...input,asset:{id:'asset-1',kind}});const last=writes.at(-1);assert.deepEqual(last.assets,[{[kind]:{id:'asset-1'}}]);assert.equal(last.metadata.instagram.type,kind==='video'?'reel':'post');}
 channel={...channel,type:'profile'};await assert.rejects(operations.createPost({...input,asset:{id:'asset-1',kind:'image'}}),{name:'BufferSchedulingUnsupportedError'});assert.equal(writes.length,2);
});
