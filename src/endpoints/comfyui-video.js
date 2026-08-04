import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import fetch from 'node-fetch';
import WebSocket from 'ws';
import sanitize from 'sanitize-filename';
import { sync as writeFileAtomicSync } from 'write-file-atomic';
import urlJoin from 'url-join';
import { delay, tryParse } from '../util.js';
import { getFileNameValidationFunction } from '../middleware/validateFileName.js';
import crypto from 'crypto';

console.log('[COMFYUI-VIDEO-RELOAD] Module loaded');

function getComfyVideoWorkflows(directories) {
    return fs
        .readdirSync(directories.comfyWorkflowsVideo)
        .filter(file => file[0] !== '.' && file.toLowerCase().endsWith('.json'))
        .sort(Intl.Collator().compare);
}

export const router = express.Router();

router.post('/workflows', async (request, response) => {
    try {
        const data = getComfyVideoWorkflows(request.user.directories);
        return response.send(data);
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.post('/workflow', async (request, response) => {
    try {
        let filePath = path.join(request.user.directories.comfyWorkflowsVideo, sanitize(String(request.body.file_name)));
        if (!fs.existsSync(filePath)) {
            filePath = path.join(request.user.directories.comfyWorkflowsVideo, 'Wan22_I2V_Default_Workflow.json');
        }
        const data = fs.readFileSync(filePath, { encoding: 'utf-8' });
        return response.send(JSON.stringify(data));
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.post('/save-workflow', async (request, response) => {
    try {
        const filePath = path.join(request.user.directories.comfyWorkflowsVideo, sanitize(String(request.body.file_name)));
        writeFileAtomicSync(filePath, request.body.workflow, 'utf8');
        const data = getComfyVideoWorkflows(request.user.directories);
        return response.send(data);
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.post('/delete-workflow', async (request, response) => {
    try {
        const filePath = path.join(request.user.directories.comfyWorkflowsVideo, sanitize(String(request.body.file_name)));
        if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
        }
        return response.sendStatus(200);
    } catch (error) {
        console.error(error);
        return response.sendStatus(500);
    }
});

router.post('/rename-workflow', getFileNameValidationFunction('old_name'), getFileNameValidationFunction('new_name'), async (request, response) => {
    try {
        const oldName = sanitize(String(request.body.old_name));
        const newName = sanitize(String(request.body.new_name));

        if (path.extname(oldName).toLowerCase() !== '.json' || path.extname(newName).toLowerCase() !== '.json') {
            return response.status(400).send('Only JSON workflow files are allowed');
        }

        const oldPath = path.join(request.user.directories.comfyWorkflowsVideo, oldName);
        const newPath = path.join(request.user.directories.comfyWorkflowsVideo, newName);

        if (!fs.existsSync(oldPath)) {
            return response.status(404).send('Workflow not found');
        }

        if (fs.existsSync(newPath)) {
            return response.status(409).send('A workflow with that name already exists');
        }

        fs.renameSync(oldPath, newPath);
        return response.sendStatus(204);
    } catch (error) {
        console.error('ComfyUI video workflow rename failed', error);
        return response.sendStatus(500);
    }
});

router.post('/loras', async (request, response) => {
    try {
        if (!request.body.url) {
            console.warn('[ComfyUI-Video] LORAS - no URL provided, returning empty list');
            return response.send([]);
        }
        const url = new URL(urlJoin(request.body.url, '/models/loras'));
        const result = await fetch(url);
        if (!result.ok) {
            throw new Error('Failed to list LoRAs from ComfyUI.');
        }
        const loras = await result.json();
        return response.send(loras);
    } catch (error) {
        console.error('ComfyUI LoRA list error:', error);
        response.status(500).send(error.message);
    }
});

router.post('/unets', async (request, response) => {
    try {
        if (!request.body.url) {
            console.warn('[ComfyUI-Video] UNETs - no URL provided, returning empty list');
            return response.send([]);
        }
        const url = new URL(urlJoin(request.body.url, '/object_info'));
        const result = await fetch(url);
        if (!result.ok) {
            throw new Error('Failed to list UNETs from ComfyUI.');
        }
        /** @type {any} */
        const data = await result.json();

        const ckpts = (data.CheckpointLoaderSimple?.input?.required?.ckpt_name?.[0] || []).map(it => ({ value: it, text: `Checkpoint: ${it}` }));
        const unets = (data.UNETLoader?.input?.required?.unet_name?.[0] || []).map(it => ({ value: it, text: `UNet: ${it}` }));

        // load list of GGUF unets from diffusion_models if the loader node is available
        const ggufs = (data.UnetLoaderGGUF?.input?.required?.unet_name?.[0] || []).map(it => ({ value: it, text: `GGUF: ${it}` }));
        const models = [...ckpts, ...unets, ...ggufs];

        // make the display names of the models somewhat presentable
        models.forEach(it => it.text = it.text.replace(/\.[^.]*$/, '').replace(/_/g, ' '));

        return response.send(models);
    } catch (error) {
        console.error('ComfyUI UNET list error:', error);
        response.status(500).send(error.message);
    }
});

router.post('/text-encoders', async (request, response) => {
    try {
        if (!request.body.url) {
            console.warn('[ComfyUI-Video] Text encoders - no URL provided, returning empty list');
            return response.send([]);
        }
        const url = new URL(urlJoin(request.body.url, '/models/text_encoders'));
        const result = await fetch(url);
        if (!result.ok) {
            throw new Error('Failed to list text encoders from ComfyUI.');
        }
        const encoders = await result.json();
        return response.send(encoders);
    } catch (error) {
        console.error('ComfyUI text encoder list error:', error);
        response.status(500).send(error.message);
    }
});

router.post('/vaes', async (request, response) => {
    try {
        if (!request.body.url) {
            console.warn('[ComfyUI-Video] VAEs - no URL provided, returning empty list');
            return response.send([]);
        }
        const url = new URL(urlJoin(request.body.url, '/models/vae'));
        const result = await fetch(url);
        if (!result.ok) {
            throw new Error('Failed to list VAEs from ComfyUI.');
        }
        const vaes = await result.json();
        return response.send(vaes);
    } catch (error) {
        console.error('ComfyUI VAE list error:', error);
        response.status(500).send(error.message);
    }
});

router.post('/upload', async (request, response) => {
    try {
        const { url, image } = request.body;
        if (!url || !image) {
            return response.status(400).send('Missing url or image');
        }

        const cleanImage = image.replace(/^data:image\/\w+;base64,/, '');
        const imageBuffer = Buffer.from(cleanImage, 'base64');
        const hash = crypto.createHash('md5').update(imageBuffer).digest('hex').slice(0, 8);
        const filename = `wan_i2v_${hash}.png`;

        const uploadUrl = new URL(urlJoin(url, '/upload/image'));
        const formData = new FormData();
        const blob = new Blob([imageBuffer], { type: 'image/png' });
        formData.append('image', blob, filename);

        const result = await fetch(uploadUrl, {
            method: 'POST',
            body: formData,
        });

        if (!result.ok) {
            const text = await result.text();
            throw new Error('Failed to upload image: ' + text);
        }

        const data = await result.json();
        return response.send({ filename: data.name, subfolder: data.subfolder || '' });
    } catch (error) {
        console.error('ComfyUI image upload error:', error);
        response.status(500).send(error.message);
    }
});

router.post('/generate', async (request, response) => {
    let wsClient = null;
    let finished = false;
    let currentPromptId = null;

    const baseUrl = request.body.url;

    const sendSSE = (event, data) => {
        if (!response.writableEnded) {
            response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        }
    };

    try {
        const promptUrl = new URL(urlJoin(baseUrl, '/prompt'));
        const clientId = crypto.randomUUID();

        // SSE headers
        response.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive',
            'X-Accel-Buffering': 'no',
        });

        // Client abort / stop → interrupt ComfyUI + close WS
        request.socket.removeAllListeners('close');
        request.socket.on('close', () => {
            if (!finished) {
                const interruptUrl = new URL(urlJoin(baseUrl, '/interrupt'));
                const interruptBody = JSON.stringify(currentPromptId ? { prompt_id: currentPromptId } : {});
                fetch(interruptUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: interruptBody,
                }).catch(() => {});
                if (wsClient) {
                    try { wsClient.close(); } catch {}
                }
            }
        });

        // Try opening a WebSocket for live progress events
        const wsUrl = new URL(urlJoin(baseUrl, '/ws'));
        wsUrl.protocol = baseUrl.startsWith('https') ? 'wss:' : 'ws:';
        wsUrl.searchParams.set('clientId', clientId);

        let wsConnected = false;
        try {
            wsClient = new WebSocket(wsUrl.href);
            // Wait for open AND the SID registration message from SwarmUI/ComfyUI.
            // The SID message confirms the backend WS is fully connected and
            // self.sockets[clientId] is registered — without it, send_sync
            // with our clientId silently drops progress events.
            await new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error('WS connect timeout')), 8000);
                const fallback = setTimeout(() => { clearTimeout(timer); resolve(); }, 3000);
                wsClient.once('open', () => { /* wait for SID below */ });
                wsClient.once('message', (raw) => {
                    try {
                        const msg = JSON.parse(raw.toString());
                        if (msg.data?.sid || msg.type === 'status') {
                            clearTimeout(fallback);
                            clearTimeout(timer);
                            resolve();
                        }
                    } catch {}
                });
                wsClient.once('error', (err) => {
                    clearTimeout(timer);
                    clearTimeout(fallback);
                    reject(err);
                });
            });
            wsConnected = true;
            console.log('[ComfyUI-Video] WS connected, SID confirmed, clientId:', clientId);
        } catch (wsErr) {
            console.warn('[ComfyUI-Video] WebSocket unavailable, falling back to polling:', wsErr.message);
            wsClient = null;
        }

        // Inject client_id into prompt body
        const promptBody = JSON.parse(request.body.prompt);
        promptBody.client_id = clientId;

        const promptResult = await fetch(promptUrl, {
            method: 'POST',
            body: JSON.stringify(promptBody),
        });
        if (!promptResult.ok) {
            const text = await promptResult.text();
            sendSSE('error', { message: 'ComfyUI returned an error.', cause: tryParse(text) });
            return response.end();
        }

        const promptData = await promptResult.json();
        const promptId = promptData.prompt_id;
        currentPromptId = promptId;
        console.log('[ComfyUI-Video] Prompt posted, promptId:', promptId);

        let item = null;

        if (wsConnected && wsClient) {
            // --- WebSocket path: stream progress, wait for completion ---
            await new Promise((resolve, reject) => {
                const cleanup = () => {
                    wsClient.removeAllListeners('message');
                    wsClient.removeAllListeners('error');
                    wsClient.removeAllListeners('close');
                };

                wsClient.on('message', (raw) => {
                    let msg;
                    try { msg = JSON.parse(raw.toString()); } catch { return; }
                    const d = msg.data || {};
                    const matches = !d.prompt_id || d.prompt_id === promptId;

                    if (msg.type === 'progress' || msg.type === 'progress_state') {
                        console.log('[ComfyUI-Video] WS msg:', msg.type, 'pid:', String(d.prompt_id || '').slice(0, 8), 'expected:', String(promptId || '').slice(0, 8), 'match:', matches);
                    }

                    if (msg.type === 'progress' && matches) {
                        console.log('[ComfyUI-Video] SSE progress (old):', d.value, '/', d.max);
                        sendSSE('progress', { value: d.value ?? 0, max: d.max ?? 0 });
                    } else if (msg.type === 'progress_state' && matches) {
                        const nodes = d.nodes || {};
                        for (const nodeState of Object.values(nodes)) {
                            if (nodeState.state === 'running' && nodeState.max > 0) {
                                console.log('[ComfyUI-Video] SSE progress (state):', nodeState.value, '/', nodeState.max, 'node:', nodeState.node_id);
                                sendSSE('progress', { value: nodeState.value ?? 0, max: nodeState.max ?? 0 });
                                break;
                            }
                        }
                    } else if (msg.type === 'execution_success' && matches) {
                        cleanup();
                        resolve();
                    } else if (msg.type === 'execution_error' && matches) {
                        cleanup();
                        reject(new Error('ComfyUI execution error'));
                    } else if (msg.type === 'execution_interrupted' && matches) {
                        cleanup();
                        reject(new Error('ComfyUI execution interrupted'));
                    }
                });

                wsClient.on('error', (err) => { cleanup(); reject(err); });
                wsClient.on('close', () => {
                    console.log('[ComfyUI-Video] WS closed, finished:', finished);
                    if (!finished) { cleanup(); reject(new Error('WebSocket closed unexpectedly')); }
                });
            });

            // Fetch the result from history
            const historyUrl = new URL(urlJoin(baseUrl, `/history/${promptId}`));
            for (let attempt = 0; attempt < 10 && !item; attempt++) {
                const result = await fetch(historyUrl);
                if (result.ok) {
                    const history = await result.json();
                    item = history[promptId];
                }
                if (!item) await delay(300);
            }
        } else {
            // --- Fallback path: poll /history (no progress events) ---
            const historyUrl = new URL(urlJoin(baseUrl, `/history/${promptId}`));
            while (!item) {
                const result = await fetch(historyUrl);
                if (!result.ok) throw new Error('ComfyUI returned an error.');
                const history = await result.json();
                item = history[promptId];
                if (item) break;
                await delay(500);
            }
        }

        if (!item) {
            sendSSE('error', { message: 'ComfyUI did not return a result.' });
            return response.end();
        }

        if (item.status?.status_str === 'error') {
            const errorMessages = item.status?.messages
                ?.filter(it => it[0] === 'execution_error')
                .map(it => it[1])
                .map(it => `${it.node_type} [${it.node_id}] ${it.exception_type}: ${it.exception_message}`)
                .join('\n') || '';
            sendSSE('error', { message: `ComfyUI generation did not succeed.\n\n${errorMessages}`.trim() });
            return response.end();
        }

        let videoInfo = null;
        for (const output of Object.values(item.outputs)) {
            if (output?.ui?.content && Array.isArray(output.ui.content)) {
                videoInfo = output.ui.content[0];
                break;
            }
            if (output?.images && Array.isArray(output.images)) {
                videoInfo = output.images[0];
                break;
            }
        }

        if (!videoInfo) {
            sendSSE('error', { message: 'ComfyUI did not return any video outputs.' });
            return response.end();
        }

        const videoUrl = new URL(urlJoin(baseUrl, '/view'));
        videoUrl.search = `?filename=${videoInfo.filename}&subfolder=${videoInfo.subfolder}&type=${videoInfo.type}`;
        const videoResponse = await fetch(videoUrl);
        if (!videoResponse.ok) {
            sendSSE('error', { message: 'Failed to fetch video from ComfyUI.' });
            return response.end();
        }

        finished = true;

        const format = path.extname(videoInfo.filename).slice(1).toLowerCase() || 'mp4';
        const videoBuffer = await videoResponse.arrayBuffer();
        sendSSE('done', { format, data: Buffer.from(videoBuffer).toString('base64') });
        response.end();
    } catch (error) {
        console.error('[ComfyUI-Video] generation error:', error);
        if (!response.headersSent) {
            response.status(500).send(error.message);
        } else if (!response.writableEnded) {
            sendSSE('error', { message: error.message });
            response.end();
        }
    } finally {
        if (wsClient) {
            try { wsClient.close(); } catch {}
        }
    }
});
