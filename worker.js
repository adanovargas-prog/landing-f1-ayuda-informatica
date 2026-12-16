async function handleCrearPago(request, env) {
    const corsHeaders = {
        "Content-Type": "application/json; charset=utf-8",
        "Access-Control-Allow-Origin": "*"
    };

    try {
        const accessToken = env.MP_ACCESS_TOKEN;
        if (!accessToken) {
            return new Response(
                JSON.stringify({
                    error: "Falta configurar la variable secreta MP_ACCESS_TOKEN en Cloudflare."
                }),
                { status: 503, headers: corsHeaders }
            );
        }

        const body = await request.json();
        const cartItems = Array.isArray(body.items) ? body.items : [];
        const entrega = body.entrega === "envio" ? "envio" : "recoger";
        const colonia = typeof body.colonia === "string" ? body.colonia.trim() : "";
        const clienteNombre = typeof body.cliente?.nombre === "string" ? body.cliente.nombre.trim() : "";
        const clienteTelefono = typeof body.cliente?.telefono === "string" ? body.cliente.telefono.trim() : "";

        if (cartItems.length === 0) {
            return new Response(
                JSON.stringify({ error: "El carrito está vacío." }),
                { status: 400, headers: corsHeaders }
            );
        }

        const origin = new URL(request.url).origin;

        // Leer catálogo oficial directamente desde los assets estáticos del Worker
        const catalogRes = await env.ASSETS.fetch(new Request(`${origin}/tienda/productos.json`));
        if (!catalogRes.ok) {
            throw new Error("No se pudo leer el catálogo oficial de productos.");
        }
        const catalogData = await catalogRes.json();
        const catalogMap = new Map(
            (catalogData.productos || []).map((p) => [String(p.articulo).trim(), p])
        );

        const mpItems = [];
        let subtotal = 0;

        for (const reqItem of cartItems) {
            const sku = String(reqItem.articulo || "").trim();
            const qty = Math.floor(Number(reqItem.cantidad || 0));
            const prod = catalogMap.get(sku);

            if (!prod || qty <= 0) {
                return new Response(
                    JSON.stringify({ error: `Producto inválido o sin existencia: ${sku}` }),
                    { status: 400, headers: corsHeaders }
                );
            }

            if (qty > prod.existencia) {
                return new Response(
                    JSON.stringify({
                        error: `Stock insuficiente para ${prod.descripcion}. Disponible: ${prod.existencia}`
                    }),
                    { status: 400, headers: corsHeaders }
                );
            }

            const unitPrice = Number(prod.precio);
            subtotal += unitPrice * qty;

            mpItems.push({
                id: prod.articulo,
                title: prod.descripcion,
                description: `SKU: ${prod.articulo}${prod.marca ? " | " + prod.marca : ""}`,
                quantity: qty,
                currency_id: "MXN",
                unit_price: unitPrice
            });
        }

        let costoEnvio = 0;
        if (entrega === "envio") {
            const zonasRes = await env.ASSETS.fetch(new Request(`${origin}/tienda/zonas-entrega.json`));
            const zonasData = zonasRes.ok ? await zonasRes.json() : { costoEnvio: 30, colonias: [] };
            costoEnvio = Number(zonasData.costoEnvio || 30);

            if (!colonia) {
                return new Response(
                    JSON.stringify({ error: "Selecciona una colonia para la entrega a domicilio." }),
                    { status: 400, headers: corsHeaders }
                );
            }

            mpItems.push({
                id: "ENVIO-CENTRO",
                title: `Entrega Zona Centro (${colonia})`,
                description: "Entrega coordinada dentro de los límites del centro",
                quantity: 1,
                currency_id: "MXN",
                unit_price: costoEnvio
            });
        }

        const now = new Date();
        const pad = (n) => String(n).padStart(2, "0");
        const orderId = `F1-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${Math.floor(1000 + Math.random() * 9000)}`;

        const preferencePayload = {
            items: mpItems,
            external_reference: orderId,
            statement_descriptor: "F1 AYUDA INFO",
            back_urls: {
                success: `${origin}/tienda/index.html?pago=aprobado`,
                pending: `${origin}/tienda/index.html?pago=pendiente`,
                failure: `${origin}/tienda/index.html?pago=fallido`
            },
            auto_return: "approved",
            metadata: {
                order_id: orderId,
                entrega,
                colonia: entrega === "envio" ? colonia : "Plaza Digital Local 57",
                cliente_nombre: clienteNombre,
                cliente_telefono: clienteTelefono
            }
        };

        const mpRes = await fetch("https://api.mercadopago.com/checkout/preferences", {
            method: "POST",
            headers: {
                Authorization: `Bearer ${accessToken}`,
                "Content-Type": "application/json"
            },
            body: JSON.stringify(preferencePayload)
        });

        const mpData = await mpRes.json();
        if (!mpRes.ok) {
            return new Response(
                JSON.stringify({
                    error: mpData.message || "Error al crear la preferencia de pago en Mercado Pago.",
                    details: mpData
                }),
                { status: 502, headers: corsHeaders }
            );
        }

        return new Response(
            JSON.stringify({
                order_id: orderId,
                total: Number((subtotal + costoEnvio).toFixed(2)),
                init_point: mpData.init_point,
                sandbox_init_point: mpData.sandbox_init_point,
                preference_id: mpData.id
            }),
            { status: 200, headers: corsHeaders }
        );
    } catch (err) {
        return new Response(
            JSON.stringify({ error: err.message || "Error interno procesando el pago." }),
            { status: 500, headers: corsHeaders }
        );
    }
}

export default {
    async fetch(request, env) {
        const url = new URL(request.url);

        if (url.pathname === "/api/crear-pago") {
            if (request.method === "OPTIONS") {
                return new Response(null, {
                    status: 204,
                    headers: {
                        "Access-Control-Allow-Origin": "*",
                        "Access-Control-Allow-Methods": "POST, OPTIONS",
                        "Access-Control-Allow-Headers": "Content-Type"
                    }
                });
            }
            if (request.method === "POST") {
                return handleCrearPago(request, env);
            }
            return new Response("Method Not Allowed", { status: 405 });
        }

        return env.ASSETS.fetch(request);
    }
};
