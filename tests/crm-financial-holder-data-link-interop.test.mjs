import assert from 'node:assert/strict';
import {generateKeyPairSync,randomBytes,randomUUID} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {createJiti} from 'jiti';

const root=fileURLToPath(new URL('../',import.meta.url));
const jiti=createJiti(import.meta.url,{alias:{'@':root,'server-only':path.join(root,'node_modules/next/dist/compiled/server-only/empty.js')}});
const movilRoot=process.env.MOVIL_HOLDER_DATA_LINK_CLIENT_ROOT;
const opaque=kind=>'MFIN-'+(kind?kind+'-':'')+randomBytes(16).toString('hex');
const digest=()=>randomBytes(32).toString('hex');

test('actual MOVIL holder client and actual CON endpoint exchange the canonical E reference and signed receipt',
  {skip:!movilRoot?'Set MOVIL_HOLDER_DATA_LINK_CLIENT_ROOT to the local MOVIL AI source for the cross-repository fixture.':false},async()=>{
    // Both application implementations are loaded unchanged. Only the transport and
    // the provider acceptance are synthetic; no HTTP request leaves this process.
    const movil=await jiti.import(path.resolve(movilRoot,'lib/finser-holder-data-intake-client.ts'));
    const archive=await jiti.import(path.resolve(movilRoot,'lib/finser-secure-capture-consent-archive-receipt.ts'));
    const con=await jiti.import('../lib/crm-financial-holder-data-link-http.ts');
    assert.deepEqual(movil.holderDataEndpoints.link,con.HOLDER_DATA_LINK_ENDPOINT);
    assert.deepEqual(movil.holderDataEndpoints.linkReceipt,con.HOLDER_DATA_LINK_RECEIPT_ENDPOINT);
    const now=new Date('2026-12-26T13:00:00.500Z'),date=ms=>new Date(now.getTime()+ms).toISOString();
    const origin='https://finserpay.com',conectamosOrigin='https://conectamos.app';
    const caseRef=opaque(''),consentEventRef=opaque('E'),ownerApprovalDigest=digest(),inboundId=randomUUID();
    const request={version:1,requestRef:opaque('E'),caseRef,scopeRef:opaque('V'),actorRef:opaque('O'),
      consentRef:opaque('C'),consentEventRef,authorizationDigest:digest(),
      archiveRef:archive.expectedFinserArchiveRef(caseRef,consentEventRef),archiveSubmissionDigest:digest(),
      sourceVersion:17,conversationId:randomUUID(),recipientDigest:digest(),inviteReceiptRef:opaque('E'),
      link:origin+'/precalificacion/movil-ai/datos#'+randomBytes(32).toString('base64url'),expiresAt:date(15*60_000)};
    const approved={caseRef,scopeRef:request.scopeRef,actorRef:request.actorRef,consentRef:request.consentRef,
      consentEventRef,conversationId:request.conversationId,ownerApprovalDigest};
    const {publicKey,privateKey}=generateKeyPairSync('ed25519'),issuerKeyId='holder-interop-issuer';
    const signer={inboundId,sessionRemaining:19,slotRemaining:3,ownerApprovalDigest,issuerKeyId,privateKey,now,
      authorityExpiresAt:date(120_000),finserOrigin:origin};
    assert.equal(movil.signHolderDataLinkAuthority({...request,requestRef:opaque('R')},signer),null);
    const authority=movil.signHolderDataLinkAuthority(request,signer);assert.ok(authority);
    const requestDigest=movil.holderDataLinkRequestDigest(request),receiptRef=opaque('E');
    assert.equal(con.holderDataLinkRequestDigest({...request,authority}),requestDigest);
    assert.deepEqual(con.parseFinancialHolderDataLink({...request,authority}),{...request,authority});
    const keys=Object.fromEntries(Object.values(movil.holderDataEndpoints).map(endpoint=>[endpoint.channel,
      {id:endpoint.channel+'-fixture',secret:randomBytes(32)}]));
    const [ingress,egress]=[keys[con.HOLDER_DATA_LINK_ENDPOINT.channel],keys[con.HOLDER_DATA_LINK_RECEIPT_ENDPOINT.channel]];
    let deliveries=0,transports=0,reservations=0;
    const handler=con.createFinancialHolderDataLinkPost(()=>({
      resolveRequestKey:id=>id===ingress.id?ingress:null,signReceiptKey:()=>egress,
      authority:{keyId:issuerKeyId,publicKey,ownerApprovalDigest},
      async receiveHolderDataLink(proof){
        deliveries++;
        assert.deepEqual(proof.body,{...request,authority});
        assert.equal(proof.authority.inboundId,inboundId);assert.equal(proof.requestDigest,requestDigest);
        return {receiptRef,status:'delivered',occurredAt:date(0)};
      },
    }),()=>now);
    const client=movil.createHolderDataIntakeClient({mode:'institutional',enabled:true,finserOrigin:origin,conectamosOrigin,
      keys,approved,authorityIssuer:{id:issuerKeyId,publicKey},now:()=>now,
      async transport(outbound){
        transports++;
        assert.equal(outbound.url,conectamosOrigin+con.HOLDER_DATA_LINK_ENDPOINT.path);
        assert.equal(outbound.method,'POST');
        const response=await handler(outbound);
        assert.equal(response.status,200);
        // An in-memory route Response has no network URL. Preserve the exact
        // already-matched URL to exercise the real institutional client check.
        Object.defineProperty(response,'url',{value:outbound.url});
        return response;
      }});
    const result=await client.dispatch(request,authority,async attempt=>{
      reservations++;assert.deepEqual(attempt,{requestRef:request.requestRef,requestDigest});return true;
    });
    assert.equal(result.status,'confirmed');
    assert.deepEqual(result.receipt,{version:1,requestRef:request.requestRef,caseRef,scopeRef:request.scopeRef,
      inviteReceiptRef:request.inviteReceiptRef,receiptRef,requestDigest,status:'delivered',occurredAt:date(0)});
    assert.ok(!Buffer.from(result.envelope.body).toString('utf8').includes(request.link));
    assert.deepEqual(await client.dispatch(request,authority,async()=>assert.fail('a repeated request must never start another attempt')),{status:'blocked'});
    assert.deepEqual({transports,reservations,deliveries},{transports:1,reservations:1,deliveries:1});
  });
