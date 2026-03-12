'use client';

import React, { createContext, useContext, useState, useEffect, useMemo } from 'react';
import { cleanPrice } from '@/lib/utils'; // ✅ Usamos tu utilidad global

const CartContext = createContext();
const avisosDados = new Set();
const stockLocalCache = new Map();

export function CartProvider({ children }) {
  const [items, setItems] = useState([]);
  const [metodoPago, setMetodoPago] = useState('efectivo');
  const [propina, setPropina] = useState(0); // 👈 Estado para el % de propina
  const [montoManual, setMontoManual] = useState(0); // 👈 Campo "Otro" (Monto manual)

  // 💾 1. Al iniciar, recuperar del navegador si existe algo (Ahora localStorage)
  useEffect(() => {
    const saved = localStorage.getItem('talanquera_cart');
    if (saved) {
      const parsed = JSON.parse(saved);
      if (parsed.length > 0) setItems(parsed);
    }

    // 🔥 SINCRONIZACIÓN ENTRE PESTAÑAS:
    const syncTabs = (e) => {
      if (e.key === 'talanquera_cart') {
        const newValue = e.newValue ? JSON.parse(e.newValue) : [];
        setItems(newValue);
      }
    };
    window.addEventListener('storage', syncTabs);
    return () => window.removeEventListener('storage', syncTabs);
  }, []);

  // 💾 2. Cada vez que cambien los items, guardarlos en el navegador
  useEffect(() => {
    localStorage.setItem('talanquera_cart', JSON.stringify(items));
  }, [items]);

const addProduct = async (product) => {
  const pId = product._id || product.id;
  const insumoId = product.insumoVinculado?._ref;
  const precioNum = cleanPrice(product.precio);
  
  // 🔍 NORMALIZACIÓN DE CATEGORÍA: Para que no falle por mayúsculas/minúsculas
  const catActual = (product.categoria || "").trim().toUpperCase();
  const esTopping = catActual === "TOPPINGS ADICIONALES" || catActual === "TOPPINGS" || catActual === "ADICIONES";

  // --- 🛡️ 1. ESCUDO PREVENTIVO (Sincronización Local) ---
  if (product.controlaInventario && insumoId) {
    const stockEnProducto = Number(product.stockActual) || 0;
    if (!stockLocalCache.has(insumoId) || stockEnProducto > Number(stockLocalCache.get(insumoId))) {
      stockLocalCache.set(insumoId, stockEnProducto);
    }
    const stockDisponible = Number(stockLocalCache.get(insumoId));
    const cantidadADescontar = Number(product.cantidadADescontar) || 1;

    if ((stockDisponible + 0.001) < cantidadADescontar) {
      alert(`🚫 STOCK AGOTADO LOCAL: No puedes agregar más "${product.nombre || product.nombrePlato}".`);
      return; 
    }
    stockLocalCache.set(insumoId, stockDisponible - cantidadADescontar);
  }

  // --- 🍎 2. LÓGICA VISUAL (Agrupación para Delis Arepas) ---
  setItems(prev => {
    // A. Si es un Topping: Buscar la última arepa y meterse adentro
    if (esTopping) {
      const copy = [...prev];
      // Buscamos la última arepa en el carrito
      const lastArepaIdx = copy.findLastIndex(it => (it.categoria || "").trim().toUpperCase() === "AREPAS");

      if (lastArepaIdx !== -1) {
        const arepaPadre = copy[lastArepaIdx];
        const nombreDelTopping = product.nombrePlato || product.nombre;
        
        const nuevoComentario = arepaPadre.comentario 
          ? `${arepaPadre.comentario}, + ${nombreDelTopping}` 
          : `+ ${nombreDelTopping}`;
        
        const nuevoPrecio = arepaPadre.precioNum + precioNum;
        
        // 🛡️ [CAMBIO CLAVE]: Guardamos el insumo dentro de la arepa para que no se pierda
        const insumosActualizados = [
          ...(arepaPadre.insumosAgrupados || []),
          { 
            insumoId: product.insumoVinculado?._ref, 
            cantidadADevolver: Number(product.cantidadADescontar) || 1 
          }
        ];

        copy[lastArepaIdx] = { 
          ...arepaPadre, 
          comentario: nuevoComentario,
          precioNum: nuevoPrecio,
          subtotalNum: arepaPadre.cantidad * nuevoPrecio,
          insumosAgrupados: insumosActualizados // <--- Aquí queda guardada la memoria del topping
        };
        // 🔥 RETORNO CRÍTICO: Evita que el topping se agregue como una fila extra
        return copy;
      }
    }

    // B. Si es una Arepa: Se agrega siempre como línea nueva (UUID) para recibir sus propios toppings
    if (catActual === "AREPAS") {
        return [...prev, { 
          ...product, 
          _id: pId, 
          lineId: crypto.randomUUID(), 
          cantidad: 1, 
          precioNum, 
          subtotalNum: precioNum, 
          comentario: '', 
          categoria: "AREPAS",
          insumosAgrupados: [] // Inicializamos la mochila de insumos vacía
        }];
    }

    // C. Agrupación normal para otros productos (Bebidas, etc.)
    const existingIdx = prev.findIndex(it => 
      (it._id || it.id) === pId && 
      (!it.comentario || it.comentario.trim() === '') && 
      (it.categoria || "").trim().toUpperCase() !== "AREPAS"
    );

    if (existingIdx !== -1) {
      const copy = [...prev];
      const nCant = copy[existingIdx].cantidad + 1;
      copy[existingIdx] = { 
        ...copy[existingIdx], 
        cantidad: nCant, 
        subtotalNum: nCant * precioNum 
      };
      return copy;
    }

    // D. Producto nuevo o sin categoría especial (Funciona igual para el resto)
    return [...prev, { 
      ...product, 
      _id: pId, 
      lineId: crypto.randomUUID(), 
      cantidad: 1, 
      precioNum, 
      subtotalNum: precioNum, 
      comentario: '', 
      categoria: product.categoria || "COCINA" 
    }];
  });

  // --- 🛡️ 3. LÓGICA DE INVENTARIO Y REVERSIÓN (Fetch) ---
  if (product.controlaInventario && insumoId) {
    fetch('/api/inventario/descontar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ insumoId, cantidad: product.cantidadADescontar || 1 })
    })
    .then(async (res) => {
      const data = await res.json();

      if (res.status === 409) {
        stockLocalCache.set(insumoId, 0);
        avisosDados.add(insumoId);

        setItems(prev => {
          // Reversión específica para Toppings
          if (esTopping) {
            const lastArepaIdx = prev.findLastIndex(it => (it.categoria || "").trim().toUpperCase() === "AREPAS");
            if (lastArepaIdx === -1) return prev;
            
            const copy = [...prev];
            const arepa = copy[lastArepaIdx];
            
            const adiciones = (arepa.comentario || "").split(", ");
            adiciones.pop();
            const revComentario = adiciones.join(", ");
            const revPrecio = arepa.precioNum - precioNum;

            // Al revertir por error de stock, también quitamos el último insumo de la mochila
            const revInsumos = [...(arepa.insumosAgrupados || [])];
            revInsumos.pop();

            copy[lastArepaIdx] = { 
              ...arepa, 
              comentario: revComentario, 
              precioNum: revPrecio, 
              subtotalNum: arepa.cantidad * revPrecio,
              insumosAgrupados: revInsumos
            };
            return copy;
          }

          // Reversión para productos normales (Se mantiene intacta)
          const idx = prev.findIndex(it => (it._id || it.id) === pId && (!it.comentario || it.comentario.trim() === ''));
          if (idx === -1) return prev;
          const copy = [...prev];
          if (copy[idx].cantidad > 1) {
            const nCant = copy[idx].cantidad - 1;
            copy[idx] = { ...copy[idx], cantidad: nCant, subtotalNum: nCant * precioNum };
          } else {
            copy.splice(idx, 1);
          }
          return copy;
        });

        alert(`🚫 ERROR DE STOCK: El servidor indica que solo quedaban ${data.disponible} unidades.`);
        return;
      }
      
      if (res.ok) {
        stockLocalCache.set(insumoId, Number(data.nuevoStock));
        if (data.alertaStockBajo && !avisosDados.has(insumoId)) {
          avisosDados.add(insumoId);
          alert(`⚠️ AVISO: Stock bajo de "${product.nombre || product.nombrePlato}" (${data.nuevoStock} disp.)`);
        }
      }
    })
    .catch(err => console.error("Error crítico inventario:", err));
  }
};
  const setCartFromOrden = (platosOrdenados = []) => {
    localStorage.removeItem('talanquera_cart');
    
    const reconstruido = platosOrdenados.map(p => ({
      lineId: p._key || crypto.randomUUID(),
      _id: p._id || p.nombrePlato,
      nombre: p.nombrePlato,
      precio: cleanPrice(p.precioUnitario),
      cantidad: Number(p.cantidad) || 1,
      precioNum: cleanPrice(p.precioUnitario),
      subtotalNum: cleanPrice(p.precioUnitario) * (Number(p.cantidad) || 1),
      comentario: p.comentario || "",
      categoria: p.categoria || "COCINA",
      // 🚨 ESTOS SON LOS CABLES QUE FALTABAN:
      controlaInventario: p.controlaInventario || false,
      insumoVinculado: p.insumoVinculado || null,
      cantidadADescontar: p.cantidadADescontar || 0
    }));

    console.log('✅ [CartContext] MESA CARGADA CON INVENTARIO:', reconstruido);
    setItems(reconstruido);
};
  const actualizarComentario = (lineId, comentario) => {
    setItems(prev =>
      prev.map(it =>
        it.lineId === lineId ? { ...it, comentario } : it
      )
    );
  };

 const decrease = async (lineId) => {
  const item = items.find(i => i.lineId === lineId);
  if (!item) return;

  // 1. CONSOLIDACIÓN: Usamos un Mapa para que si un ID se repite, se sume en lugar de duplicarse
  const mapaDevolucion = new Map();

  // A. Insumo del Plato Principal (Ej: Masa de arepa o Bebida)
  if (item.controlaInventario && item.insumoVinculado?._ref) {
    const id = item.insumoVinculado._ref;
    const cant = Number(item.cantidadADescontar) || 1;
    mapaDevolucion.set(id, (mapaDevolucion.get(id) || 0) + cant);
  }

  // B. Insumos de la "Mochila" (Toppings agrupados)
  if (item.insumosAgrupados && item.insumosAgrupados.length > 0) {
    item.insumosAgrupados.forEach(ins => {
      if (ins.insumoId) {
        const cantTopping = Number(ins.cantidadADevolver) || 1;
        // Si el ID ya existe (porque es igual al principal), se suma. Si no, se crea.
        mapaDevolucion.set(ins.insumoId, (mapaDevolucion.get(ins.insumoId) || 0) + cantTopping);
      }
    });
  }

  // 2. CONVERSIÓN: Pasamos el mapa al formato de array que tu API ya conoce
  const insumosParaDevolver = Array.from(mapaDevolucion.entries()).map(([id, totalCant]) => ({
    insumoId: id,
    cantidad: totalCant,
    // Mantenemos la estructura de 'insumos' por compatibilidad con tu backend
    insumos: [{ _id: id, cantidad: totalCant }]
  }));

  // 3. EJECUCIÓN DE DEVOLUCIÓN
  if (insumosParaDevolver.length > 0) {
    try {
      // Actualización local PREVENTIVA (forzamos Number para evitar errores de texto)
      insumosParaDevolver.forEach(ins => {
        const actual = Number(stockLocalCache.get(ins.insumoId)) || 0;
        stockLocalCache.set(ins.insumoId, actual + ins.cantidad);
      });

      const res = await fetch('/api/inventario/devolver', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: insumosParaDevolver })
      });

      if (res.ok) {
        const data = await res.json();
        // Sincronizamos con el stock real del servidor si viene en la respuesta
        if (data.nuevoStock && insumosParaDevolver.length === 1) {
           stockLocalCache.set(insumosParaDevolver[0].insumoId, Number(data.nuevoStock));
        }
        // Limpiamos alertas si el stock ya es saludable
        if (!data.alertaStockBajo) {
          insumosParaDevolver.forEach(ins => avisosDados.delete(ins.insumoId));
        }
      }
    } catch (e) {
      console.error("Error devolviendo stock:", e);
    }
  }

  // 4. LÓGICA DE UI: Mantengo tu lógica original para no dañar bebidas
  setItems(prev => {
    const idx = prev.findIndex(i => i.lineId === lineId);
    if (idx === -1) return prev;
    
    const copy = [...prev];
    // Arepas se borran siempre completas. Otros (bebidas) bajan de 1 en 1.
    if (copy[idx].cantidad <= 1 || (copy[idx].categoria || "").toUpperCase() === "AREPAS") {
      return prev.filter(i => i.lineId !== lineId);
    } else {
      const nuevaCant = copy[idx].cantidad - 1;
      copy[idx] = { 
        ...copy[idx], 
        cantidad: nuevaCant,
        subtotalNum: nuevaCant * (copy[idx].precioNum || 0)
      };
      return copy;
    }
  });
};
  const clear = () => {
    setItems([]);
    setPropina(0);
    setMontoManual(0);
    localStorage.removeItem('talanquera_cart');
    localStorage.removeItem('talanquera_mesa');
  };
  const clearWithStockReturn = async () => {
  // 1. Usamos un Mapa para consolidar cantidades por ID único
  const mapaDevolucion = new Map();

  items.forEach(it => {
    // --- A. PLATO PRINCIPAL (Bebidas, Masa de Arepa, etc.) ---
    if (it.controlaInventario && (it.insumoVinculado?._ref || it.insumoId)) {
      const id = it.insumoVinculado?._ref || it.insumoId;
      const cantPrincipal = (Number(it.cantidadADescontar) || 1) * (Number(it.cantidad) || 1);
      
      mapaDevolucion.set(id, (mapaDevolucion.get(id) || 0) + cantPrincipal);
    }

    // --- B. TOPPINGS (LA MOCHILA) ---
    if (it.insumosAgrupados && it.insumosAgrupados.length > 0) {
      it.insumosAgrupados.forEach(ins => {
        if (ins.insumoId) {
          const cantTopping = (Number(ins.cantidadADevolver) || 1) * (Number(it.cantidad) || 1);
          
          mapaDevolucion.set(ins.insumoId, (mapaDevolucion.get(ins.insumoId) || 0) + cantTopping);
        }
      });
    }
  });

  // 2. Convertimos el mapa al array masivo que espera la API
  const itemsParaDevolver = Array.from(mapaDevolucion.entries()).map(([id, totalCant]) => ({
    insumoId: id,
    cantidad: totalCant,
    // Estructura de compatibilidad para tu backend
    insumos: [{ _id: id, cantidad: totalCant }]
  }));

  // 3. ENVÍO A LA API
  if (itemsParaDevolver.length > 0) {
    try {
      // Sincronización local inmediata (usando Number() para evitar saltos locos)
      itemsParaDevolver.forEach(ins => {
        const actual = Number(stockLocalCache.get(ins.insumoId)) || 0;
        stockLocalCache.set(ins.insumoId, actual + ins.cantidad);
        avisosDados.delete(ins.insumoId); // Limpiamos alertas de stock bajo
      });

      await fetch('/api/inventario/devolver', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          items: itemsParaDevolver 
        })
      });
      console.log("✅ Inventario consolidado devuelto con éxito");
    } catch (e) {
      console.error("Error crítico devolviendo stock masivo:", e);
    }
  }
  
  // 4. Limpieza visual y de localStorage
  clear(); 
};
  // 🧮 CÁLCULO DEL TOTAL BLINDADO
  const total = useMemo(() => {
    const subtotalProductos = items.reduce((s, it) => s + (it.precioNum * it.cantidad), 0);
    
    // Si la propina es manual (-1), ignoramos porcentajes y sumamos el monto puro
    if (propina === -1) {
      return subtotalProductos + Number(montoManual);
    }
    
    const valorPropinaPorcentaje = subtotalProductos * (propina / 100);
    return subtotalProductos + valorPropinaPorcentaje;
  }, [items, propina, montoManual]);

  return (
    <CartContext.Provider value={{
      items,
      addProduct,
      setCartFromOrden,
      decrease,
      clear,
      clearWithStockReturn,
      total,
      metodoPago,
      setMetodoPago,
      propina,
      setPropina,
      montoManual,
      setMontoManual,
      actualizarComentario,
      cleanPrice: cleanPrice
    }}>
      {children}
    </CartContext.Provider>
  );
}

export const useCart = () => useContext(CartContext);