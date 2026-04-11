import pkg from '@whiskeysockets/baileys';
const { default: makeWASocket, DisconnectReason, useMultiFileAuthState, fetchLatestBaileysVersion } = pkg;
import Anthropic from '@anthropic-ai/sdk';
import express from 'express';
import qrcodeTerminal from 'qrcode-terminal';
import QRCode from 'qrcode';
import pino from 'pino';
import fs from 'fs';
import { rm } from 'fs/promises';

const CLAUDE_API_KEY = process.env.CLAUDE_API_KEY || 'tu-api-key-aqui';
const PORT = process.env.PORT || 3000;
const NOTIFICATION_NUMBER = '5212969644572@s.whatsapp.net';

const anthropic = new Anthropic({ apiKey: CLAUDE_API_KEY });
const logger = pino({ level: 'silent' });

let latestQR = null;
let botConnected = false;
let sock = null;

const MENU_INFO = `
BAGGO'S BAGUETTERÍA
📍 C. Ricardo Flores Magón #62, José Cardel
🕒 Miércoles a Lunes: 2:00 PM - 10:00 PM
❌ CERRADO MARTES

🥖 BAGUETTES:
• Jamón con queso: 15cm $65 / 30cm $110
• Carnes Frías: 15cm $65 / 30cm $115
• BBQ: 15cm $70 / 30cm $125
• Milaneso: 15cm $70 / 30cm $135
• 🇲🇽 Mexicano: 15cm $70 / 30cm $120

🔥 ARMA TU COMBO POR SOLO $35 PESOS:
Cualquier baguette + orden de papas + refresco o agua

🎁 PROMOCIONES:
• PROMO Baggo 30cm + Papas: $135
• PROMO 2 Baggo's 30cm + Papas: $200

🥤 REFRESCOS: $25 (Pepsi, Mirinda, Seven Up, Manzanita)
💧 AGUA: $15
🍟 PAPAS: $35
🧀 EXTRA QUESO: $10

🥫 ADEREZOS: Ranch, Jalapeños, Chipotle, Picante

🚚 DOMICILIO:
• GRATIS en Cardel (1 baguette 30cm o 2 de 15cm)
• $30 colonias cercanas
• $50 colonias foráneas

💳 PAGO: Efectivo, Transferencia, Tarjeta (si se solicita)

⏱️ TIEMPO: 30-40 min (Cardel) | 40-50 min (foráneas)

📞 PEDIDOS: 296 175 2094
`;

const SYSTEM_PROMPT = `Eres el asistente virtual de Baggo's Baguettería.

PERSONALIDAD: Amigable, profesional, eficiente. Español mexicano casual. Emojis moderados (1-2 por mensaje). Breve y directo.

INFORMACIÓN: ${MENU_INFO}

TU TRABAJO:
1. Saludar
2. Ayudar a elegir
3. Confirmar pedido completo (productos, tamaños, combo/promo, aderezos, refresco, dirección, pago, total)
4. Ofrecer combo (+$35) cuando pidan sencillo
5. Calcular envío
6. Sugerir PROMO $135 cuando convenga

REGLAS:
- SIEMPRE calcula total correcto
- Combo: precio baguette + $35
- PROMO $135: 1 baguette 30cm + papas
- PROMO $200: 2 baguettes 30cm + papas
- Pregunta TODO antes de confirmar
- Si martes, avisa cerrado
- Si >10pm, avisa horario

CONFIRMACIÓN: Al confirmar, incluye al final:
PEDIDO_JSON:
{"productos":[{"nombre":"...","tamaño":"15cm/30cm","precio":0,"esCombo":true/false,"esPromo":true/false,"refresco":"...","aderezos":["..."]}],"domicilio":true/false,"direccion":"...","costoEnvio":0,"total":0,"pago":"...","telefono":"","hora":"..."}`;

const conversaciones = new Map();

async function procesarMensaje(mensaje, numeroCliente) {
    try {
        let historial = conversaciones.get(numeroCliente) || [];
        historial.push({ role: 'user', content: mensaje });
        
        const response = await anthropic.messages.create({
            model: 'claude-sonnet-4-20250514',
            max_tokens: 1024,
            system: SYSTEM_PROMPT,
            messages: historial
        });
        
        const respuesta = response.content[0].text;
        historial.push({ role: 'assistant', content: respuesta });
        
        if (historial.length > 20) historial = historial.slice(-20);
        conversaciones.set(numeroCliente, historial);
        
        if (respuesta.includes('PEDIDO_JSON:')) {
            const jsonMatch = respuesta.match(/PEDIDO_JSON:\s*(\{[\s\S]*\})/);
            if (jsonMatch) {
                try {
                    const pedido = JSON.parse(jsonMatch[1]);
                    await notificarPedido(pedido, numeroCliente);
                } catch (e) {
                    console.error('Error parseando pedido:', e);
                }
            }
        }
        
        return respuesta.replace(/PEDIDO_JSON:[\s\S]*$/, '').trim();
    } catch (error) {
        console.error('Error procesando mensaje:', error);
        return 'Disculpa, tuve un problema. ¿Puedes intentar de nuevo?';
    }
}

async function notificarPedido(pedido, numeroCliente) {
    const mensaje = `🔔 NUEVO PEDIDO

📦 ${pedido.productos.map(p => {
    let l = `• ${p.nombre} ${p.tamaño}`;
    if (p.esCombo) l += ' (COMBO)';
    if (p.esPromo) l += ' (PROMO)';
    l += ` - $${p.precio + (p.esCombo ? 35 : 0)}`;
    if (p.refresco) l += `\n  🥤 ${p.refresco}`;
    if (p.aderezos?.length > 0) l += `\n  🥫 ${p.aderezos.join(', ')}`;
    return l;
}).join('\n')}

${pedido.domicilio ? '🚚 DOMICILIO' : '🏪 RECOGER'}
${pedido.direccion ? `📍 ${pedido.direccion}` : ''}
${pedido.costoEnvio > 0 ? `💰 Envío: $${pedido.costoEnvio}` : '✅ GRATIS'}

💵 TOTAL: $${pedido.total}
💳 ${pedido.pago}

⏱️ ${pedido.hora || new Date().toLocaleTimeString('es-MX', {hour:'2-digit',minute:'2-digit'})}
📞 ${numeroCliente.replace('@s.whatsapp.net', '')}

═══════════════════════
COMANDA PARA COCINA
═══════════════════════`;

    console.log('\n' + mensaje + '\n');
    
    if (sock) {
        try {
            await sock.sendMessage(NOTIFICATION_NUMBER, { text: mensaje });
        } catch (error) {
            console.error('No se pudo notificar:', error.message);
        }
    }
}

async function limpiarSesion() {
    try {
        if (fs.existsSync('./auth_info_baileys')) {
            await rm('./auth_info_baileys', { recursive: true, force: true });
            console.log('✅ Sesión anterior eliminada');
        }
    } catch (error) {
        console.log('⚠️ No se pudo limpiar sesión:', error.message);
    }
}

async function iniciarBot() {
    try {
        // Limpiar sesión anterior para forzar QR nuevo
        await limpiarSesion();
        
        const { version } = await fetchLatestBaileysVersion();
        const { state, saveCreds } = await useMultiFileAuthState('auth_info_baileys');
        
        sock = makeWASocket({
            version,
            auth: state,
            printQRInTerminal: false,
            logger,
            browser: ['Baggo Bot', 'Chrome', '1.0.0']
        });
        
        sock.ev.on('creds.update', saveCreds);
        
        sock.ev.on('connection.update', async (update) => {
            const { connection, lastDisconnect, qr } = update;
            
            if (qr) {
                console.log('\n🔵 QR GENERADO\n');
                qrcodeTerminal.generate(qr, { small: true });
                latestQR = qr;
                botConnected = false;
            }
            
            if (connection === 'close') {
                const shouldReconnect = lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut;
                console.log('Conexión cerrada. Reconectando:', shouldReconnect);
                
                if (shouldReconnect) {
                    // Limpiar y reiniciar
                    await limpiarSesion();
                    setTimeout(iniciarBot, 3000);
                }
            } else if (connection === 'open') {
                console.log('\n✅ BOT CONECTADO\n');
                console.log('📱 296 175 2094');
                console.log('🤖 Listo\n');
                botConnected = true;
                latestQR = null;
            }
        });
        
        sock.ev.on('messages.upsert', async ({ messages }) => {
            const m = messages[0];
            
            if (!m.message || m.key.fromMe) return;
            
            const messageType = Object.keys(m.message)[0];
            if (messageType !== 'conversation' && messageType !== 'extendedTextMessage') return;
            
            const texto = m.message.conversation || m.message.extendedTextMessage?.text;
            if (!texto) return;
            
            const numeroCliente = m.key.remoteJid;
            console.log(`\n📨 ${numeroCliente}: "${texto}"\n`);
            
            const saludos = ['hola', 'buenos', 'buenas', 'menu', 'menú', 'que tienen', 'qué tienen'];
            const esSaludo = saludos.some(s => texto.toLowerCase().includes(s));
            
            if (esSaludo && fs.existsSync('./menu.jpg')) {
                try {
                    await sock.sendMessage(numeroCliente, {
                        image: { url: './menu.jpg' },
                        caption: '🥖 Aquí está nuestro menú'
                    });
                } catch (e) {
                    console.log('No se pudo enviar menú');
                }
            }
            
            const respuesta = await procesarMensaje(texto, numeroCliente);
            await sock.sendMessage(numeroCliente, { text: respuesta });
            console.log(`✅ Respuesta enviada\n`);
        });
        
    } catch (error) {
        console.error('Error iniciando bot:', error);
        setTimeout(iniciarBot, 5000);
    }
}

const app = express();

app.get('/', (req, res) => {
    res.send(`
        <html>
        <head>
            <title>Baggo Bot</title>
            <meta charset="UTF-8">
            <meta http-equiv="refresh" content="5">
            <style>
                body {
                    font-family: Arial;
                    max-width: 800px;
                    margin: 50px auto;
                    padding: 20px;
                    background: #1a1a1a;
                    color: white;
                }
                .status {
                    background: ${botConnected ? '#059669' : '#f59e0b'};
                    padding: 20px;
                    border-radius: 10px;
                    margin: 20px 0;
                }
                .info {
                    background: #2a2a2a;
                    padding: 15px;
                    border-radius: 8px;
                    margin: 10px 0;
                }
                a {
                    color: #FF8C00;
                    text-decoration: none;
                    font-weight: bold;
                    font-size: 1.2em;
                }
            </style>
        </head>
        <body>
            <h1>🤖 Baggo's Bot</h1>
            <div class="status">
                <h2>${botConnected ? '✅ Bot Conectado' : '⏳ Esperando conexión...'}</h2>
                <p>${botConnected ? 'El bot está procesando pedidos' : 'Escanea el QR para conectar'}</p>
            </div>
            ${!botConnected ? '<div class="info"><a href="/qr">📱 VER QR PARA CONECTAR</a></div>' : ''}
            <div class="info">
                <h3>📊 Estado:</h3>
                <p><strong>Número:</strong> 296 175 2094</p>
                <p><strong>Conversaciones:</strong> ${conversaciones.size}</p>
                <p><strong>Uptime:</strong> ${process.uptime().toFixed(0)}s</p>
            </div>
        </body>
        </html>
    `);
});

app.get('/qr', async (req, res) => {
    if (botConnected) {
        res.send(`
            <html>
            <head><title>Bot Conectado</title></head>
            <body style="background: #1a1a1a; color: white; text-align: center; padding: 50px; font-family: Arial;">
                <h1>✅ Bot ya está conectado</h1>
                <p>No necesitas escanear ningún QR</p>
                <p><a href="/" style="color: #FF8C00;">Volver</a></p>
            </body>
            </html>
        `);
        return;
    }
    
    if (!latestQR) {
        res.send(`
            <html>
            <head>
                <title>Esperando QR</title>
                <meta http-equiv="refresh" content="2">
            </head>
            <body style="background: #1a1a1a; color: white; text-align: center; padding: 50px; font-family: Arial;">
                <h1>⏳ Generando QR...</h1>
                <p>Espera unos segundos</p>
                <p style="font-size: 0.9em; color: #999;">La página se actualiza automáticamente</p>
            </body>
            </html>
        `);
        return;
    }
    
    try {
        const qrImage = await QRCode.toDataURL(latestQR);
        res.send(`
            <html>
            <head><title>QR - Baggo Bot</title></head>
            <body style="background: #1a1a1a; color: white; text-align: center; padding: 50px; font-family: Arial;">
                <h1>📱 Escanea este QR con WhatsApp</h1>
                <p style="font-size: 1.2em;">Número: <strong>296 175 2094</strong></p>
                <img src="${qrImage}" style="max-width: 400px; background: white; padding: 20px; border-radius: 10px; margin: 20px 0;"/>
                <div style="background: #2a2a2a; padding: 20px; border-radius: 10px; max-width: 500px; margin: 20px auto;">
                    <h3>📲 Cómo escanear:</h3>
                    <ol style="text-align: left;">
                        <li>Abre WhatsApp (número 296 175 2094)</li>
                        <li>Toca los 3 puntos (⋮)</li>
                        <li>Toca "Dispositivos vinculados"</li>
                        <li>Toca "Vincular un dispositivo"</li>
                        <li>Escanea este QR</li>
                    </ol>
                </div>
            </body>
            </html>
        `);
    } catch (error) {
        res.send('<h1>Error generando QR</h1>');
    }
});

app.listen(PORT, () => {
    console.log(`🌐 Servidor en puerto ${PORT}`);
});

iniciarBot();
