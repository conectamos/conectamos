// Runtime self-test only: no account, database, microphone or network access.
// The sample is a short generated PCM tone, never a customer recording.
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const MAX_BYTES=8*1024*1024;
const formats=[
  {name:'webm',demuxer:'matroska',encoder:'libopus',muxer:'webm'},
  {name:'ogg',demuxer:'ogg',encoder:'libopus',muxer:'ogg'},
  {name:'mp4',demuxer:'mov',encoder:'aac',muxer:'mp4'},
];
const common=['-hide_banner','-loglevel','error','-nostdin','-threads','1','-protocol_whitelist','pipe'];
function probeError(code){return Object.assign(new Error('No fue posible verificar FFmpeg, libopus y los formatos de grabación.'),{code});}
export function crmAudioProbeWave(){
  const sampleRate=48000,count=sampleRate/5,bytes=count*2,buffer=Buffer.alloc(44+bytes);
  buffer.write('RIFF');buffer.writeUInt32LE(36+bytes,4);buffer.write('WAVEfmt ',8);buffer.writeUInt32LE(16,16);
  buffer.writeUInt16LE(1,20);buffer.writeUInt16LE(1,22);buffer.writeUInt32LE(sampleRate,24);buffer.writeUInt32LE(sampleRate*2,28);
  buffer.writeUInt16LE(2,32);buffer.writeUInt16LE(16,34);buffer.write('data',36);buffer.writeUInt32LE(bytes,40);
  for(let i=0;i<count;i++)buffer.writeInt16LE(Math.round(Math.sin(2*Math.PI*440*i/sampleRate)*2048),44+i*2);
  return buffer;
}
function opus(bytes){return bytes.length>=64&&bytes.subarray(0,4).toString('ascii')==='OggS'&&bytes.subarray(0,8192).includes(Buffer.from('OpusHead'));}
/** Exercises native decoding and libopus encoding for all three MediaRecorder
 * containers. Success verifies the installed runtime, not WhatsApp delivery. */
export async function verifyCrmAudioRuntime({spawn:launch=spawn,timeoutMs=15000}={}){
  const budget=Math.max(1,Math.min(60000,Number(timeoutMs)||15000)),expires=performance.now()+budget;
  async function run(args,input){
    const remaining=expires-performance.now();if(remaining<=0)throw probeError('FFMPEG_TIMEOUT');
    return new Promise((resolve,reject)=>{
      let child;try{child=launch('ffmpeg',args,{shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});}catch{reject(probeError('FFMPEG_UNAVAILABLE'));return;}
      const parts=[];let size=0,settled=false;
      const finish=(error)=>{if(settled)return;settled=true;clearTimeout(timer);if(error){child.kill('SIGKILL');reject(error);}else resolve(Buffer.concat(parts,size));};
      const timer=setTimeout(()=>finish(probeError('FFMPEG_TIMEOUT')),remaining);
      child.stdout.on('data',part=>{size+=part.length;if(size>MAX_BYTES)finish(probeError('FFMPEG_OUTPUT_TOO_LARGE'));else parts.push(part);});
      child.stderr.resume();child.stdin.on('error',()=>undefined);
      child.on('error',error=>finish(probeError(error?.code==='ENOENT'?'FFMPEG_NOT_FOUND':'FFMPEG_UNAVAILABLE')));
      child.on('close',code=>finish(code===0?null:probeError('FFMPEG_CODEC_CHECK_FAILED')));
      child.stdin.end(input);
    });
  }
  const versionBytes=await run(['-version']),version=versionBytes.toString('utf8').split(/\r?\n/)[0];
  if(!/^ffmpeg version [\w.+-]+/.test(version))throw probeError('FFMPEG_INVALID_VERSION');
  const sample=crmAudioProbeWave(),inputs=[];
  for(const format of formats){
    const recording=await run([...common,'-f','wav','-i','pipe:0','-map','0:a:0','-vn','-t','0.2','-ac','1','-ar','48000','-c:a',format.encoder,
      ...(format.muxer==='mp4'?['-movflags','frag_keyframe+empty_moov']:[]),'-threads','1','-f',format.muxer,'pipe:1'],sample);
    // Same forced demuxer/pipe-only/Opus output policy as lib/crm-audio.ts.
    const converted=await run([...common,'-f',format.demuxer,'-i','pipe:0','-map','0:a:0','-vn','-t','300','-ac','1','-ar','48000','-c:a','libopus','-b:a','48k','-threads','1','-f','ogg','pipe:1'],recording);
    if(!opus(converted))throw probeError('FFMPEG_INVALID_OPUS');
    await run([...common,'-f','ogg','-i','pipe:0','-map','0:a:0','-vn','-f','null','pipe:1'],converted);
    inputs.push(format.name);
  }
  return {available:true,version:version.split(/\s+/).slice(0,3).join(' ').slice(0,100),inputs,output:'ogg/opus',externalRequests:0};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  try{console.log(JSON.stringify(await verifyCrmAudioRuntime()));}
  catch(error){
    console.error(JSON.stringify({available:false,code:/^FFMPEG_[A-Z_]+$/.test(error?.code)?error.code:'FFMPEG_VERIFY_FAILED'}));
    if(!process.argv.includes('--deploy')||process.env.CRM_AUDIO_ENABLED==='true')process.exitCode=1;
  }
}
