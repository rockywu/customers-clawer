import type { Plugin } from 'vite';
import { infer } from './runner/semantic.js';

// Exposed only by the local Vite development server. Requests must come from
// its own page and explicitly select a paid operation in the workbench.
export function workflowDevAI(): Plugin {
  let running = false;
  return {
    name: 'clawer-workflow-dev-ai',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__workflow_dev_ai', async (req,res) => {
        const address = server.httpServer?.address();
        const host = typeof address === 'object' && address ? '127.0.0.1:' + address.port : '';
        const reply = (status: number, body: unknown) => {
          if (res.destroyed) return;
          res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});
          res.end(JSON.stringify(body));
        };
        if (req.method !== 'POST' || !host || req.headers.host !== host ||
          req.headers.origin !== 'http://' + host || req.headers['content-type'] !== 'application/json' ||
          req.headers['x-clawer-model-test'] !== '1') return reply(403,{error:'请求不来自本地开发页面。'});
        if (running) return reply(409,{error:'请等待当前模型请求结束。'});
        running = true;
        const cancelled = new AbortController();
        res.once('close',()=>{ if (!res.writableEnded) cancelled.abort(); });
        try {
          const chunks: Buffer[] = [];
          let bytes = 0;
          for await (const chunk of req) {
            bytes += chunk.length;
            if (bytes > 32*1024) return reply(413,{error:'样本超过 32 KiB。'});
            chunks.push(chunk);
          }
          const {op,input} = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
          if (!['search','analyze','reply'].includes(op) || !input || typeof input !== 'object' || Array.isArray(input))
            return reply(400,{error:'模型测试参数无效。'});
          reply(200,await infer(op,input,cancelled.signal));
        } catch (error) {
          const code = error instanceof Error && /^AI_[A-Z_]+$/.test(error.message) ? error.message : 'AI_INVALID';
          reply(502,{error:code});
        } finally {
          running = false;
        }
      });
    },
  };
}
