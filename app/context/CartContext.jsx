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
  const itemADisminuir = items.find(i => i.lineId === lineId);
  if (!itemADisminuir) return;

  // 1. RECOLECCIÓN DE INSUMOS (Mantenemos la estructura que tu API ya conoce)
  let insumosParaDevolver = [];

  // Plato principal (Masa de Arepa, Bebida, etc.)
  if (itemADisminuir.controlaInventario && itemADisminuir.insumoVinculado?._ref) {
    const unidadInsumoXPlato = Number(itemADisminuir.cantidadADescontar) || 1;
    insumosParaDevolver.push({
      insumoId: itemADisminuir.insumoVinculado._ref,
      cantidad: unidadInsumoXPlato,
      // 🚨 Mantenemos la estructura exacta de tu "Cambio Crítico" anterior
      insumos: [{ _id: itemADisminuir.insumoVinculado._ref, cantidad: unidadInsumoXPlato }]
    });
  }

  // Toppings (La "Mochila" que ahora permite que vuelvan al inventario)
  if (itemADisminuir.insumosAgrupados && itemADisminuir.insumosAgrupados.length > 0) {
    itemADisminuir.insumosAgrupados.forEach(ins => {
      insumosParaDevolver.push({
        insumoId: ins.insumoId,
        cantidad: ins.cantidadADevolver,
        insumos: [{ _id: ins.insumoId, cantidad: ins.cantidadADevolver }]
      });
    });
  }

  // 2. LLAMADA A LA API (Una sola petición masiva para mayor velocidad)
  if (insumosParaDevolver.length > 0) {
    // Escudo local inmediato (Para que el mesero pueda volver a agregar rápido)
    insumosParaDevolver.forEach(ins => {
      const stockActualEnMapa = stockLocalCache.get(ins.insumoId) || 0;
      stockLocalCache.set(ins.insumoId, stockActualEnMapa + ins.cantidad);
    });

    try {
      const res = await fetch('/api/inventario/devolver', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          items: insumosParaDevolver 
        })
      });

      if (res.ok) {
        const data = await res.json();
        
        // Sincronización final con la respuesta real del servidor
        insumosParaDevolver.forEach(ins => {
          // Si la API retorna el stock exacto, lo usamos para el principal
          if (data.nuevoStock && ins.insumoId === itemADisminuir.insumoVinculado?._ref) {
             stockLocalCache.set(ins.insumoId, Number(data.nuevoStock));
          }
          
          // 🛡️ REVISIÓN CON LUPA: Limpiar avisos de stock bajo solo si la API lo permite
          if (!data.alertaStockBajo) {
             avisosDados.delete(ins.insumoId);
          }
        });
      }
    } catch (err) {
      console.error("Error al devolver stock:", err);
    }
  }

  // 3. LÓGICA DE UI (Sin cambios para los productos normales)
  setItems(prev => {
    const idx = prev.findIndex(i => i.lineId === lineId);
    if (idx === -1) return prev;
    
    const copy = [...prev];
    
    // Las Arepas SIEMPRE se borran de una (porque son un solo plato armado)
    // Los demás productos (bebidas) siguen bajando de 1 en 1
    if (copy[idx].cantidad <= 1 || (copy[idx].categoria || "").toUpperCase() === "AREPAS") {
      copy.splice(idx, 1);
    } else {
      const nuevaCant = copy[idx].cantidad - 1;
      copy[idx] = { 
        ...copy[idx], 
        cantidad: nuevaCant,
        subtotalNum: nuevaCant * (copy[idx].precioNum || 0)
      };
    }
    return copy;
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
  // 1. Lista maestra para recolectar todo (Arepas, Toppings, Bebidas)
  const itemsParaDevolver = [];

  items.forEach(it => {
    // --- A. PRODUCTO PRINCIPAL ---
    // Mantenemos tu filtro exacto: it.controlaInventario && (it.insumoVinculado?._ref || it.insumoId)
    if (it.controlaInventario && (it.insumoVinculado?._ref || it.insumoId)) {
      itemsParaDevolver.push({
        insumoId: it.insumoVinculado?._ref || it.insumoId,
        // Tu lógica original: cantidad unitaria x cantidad en carrito
        cantidad: (Number(it.cantidadADescontar) || 1) * (Number(it.cantidad) || 1)
      });
    }

    // --- B. TOPPINGS (LA MOCHILA) ---
    // Si la Arepa tiene extras, los desglosamos aquí mismo
    if (it.insumosAgrupados && it.insumosAgrupados.length > 0) {
      it.insumosAgrupados.forEach(ins => {
        itemsParaDevolver.push({
          insumoId: ins.insumoId,
          // Multiplicamos el topping por la cantidad de arepas en la fila
          cantidad: (Number(ins.cantidadADevolver) || 1) * (Number(it.cantidad) || 1)
        });
      });
    }
  });

  // 2. ENVÍO MASIVO (Igual que tu versión anterior pero con los datos completos)
  if (itemsParaDevolver.length > 0) {
    try {
      // Sincronización de stock local para que el mesero vea el cambio YA
      itemsParaDevolver.forEach(ins => {
        const actual = stockLocalCache.get(ins.insumoId) || 0;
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
      console.log("✅ Stock completo devuelto (Principales + Toppings)");
    } catch (e) {
      console.error("Error crítico devolviendo stock masivo:", e);
    }
  }
  
  // 3. Limpieza de pantalla y localStorage (Tu función clear original)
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