import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { StatusBar } from 'expo-status-bar';
import { createProductsApi, displayPrice, ProductsStore } from './products';
import type { Product } from './products';
import type { SessionStore } from './session';
import type { User } from './api';

function Button({ title, onPress, disabled = false }: { title: string; onPress: () => void; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ disabled }} disabled={disabled}
    onPress={onPress} style={({ pressed }) => [styles.button, (pressed || disabled) && styles.dim]}>
    <Text style={styles.buttonText}>{title}</Text>
  </Pressable>;
}
export function ProductsScreen({ session, user, base, onBack, initialLow = false }: { session: SessionStore; user: User; base: string; onBack: () => void; initialLow?: boolean }) {
  const [store] = useState(() => {
    const api = createProductsApi(base);
    return new ProductsStore(query => session.read(token => api(token, query, user.role)));
  });
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const list = useRef<FlatList<Product>>(null);
  useEffect(() => { void store.load({ kind: initialLow && user.role === 'ADMINISTRADOR' ? 'low' : 'catalog', after: null }); return store.dispose; }, [store, initialLow, user.role]);
  useEffect(() => { list.current?.scrollToOffset({ offset: 0, animated: false }); }, [state.query]);
  const ready = state.kind === 'ready' ? state.data : null;
  const detail = ready?.kind === 'product' ? ready.product : null;
  const page = ready?.kind === 'page' ? ready : null;
  const loading = state.kind === 'loading';
  const first = () => { void store.load({ kind: state.query.kind === 'low' ? 'low' : 'catalog', after: null }); };
  return <SafeAreaView style={styles.safe}>
    <StatusBar style="dark" />
    <FlatList ref={list} data={page?.products ?? []} keyExtractor={product => product.id} contentContainerStyle={styles.page}
      ListHeaderComponent={<View style={styles.stack}>
        <Button title="Volver a mi cuenta" onPress={onBack} />
        <Text style={styles.eyebrow}>SGCI · CONSULTAS</Text>
        <Text accessibilityRole="header" style={styles.heading}>{state.query.kind === 'detail' ? 'Detalle de producto' : state.query.kind === 'low' ? 'Bajo stock' : 'Productos'}</Text>
        <Text style={styles.copy}>{user.role === 'ADMINISTRADOR' ? 'Catálogo: activos e inactivos. Bajo stock: solo activos.' : 'Catálogo de productos activos.'} Solo consulta.</Text>
        <View style={styles.actions}>
          <Button title="Catálogo" onPress={() => { void store.load({ kind: 'catalog', after: null }); }} />
          {user.role === 'ADMINISTRADOR' && <Button title="Bajo stock" onPress={() => { void store.load({ kind: 'low', after: null }); }} />}
        </View>
        <Button title="Actualizar consulta" disabled={loading} onPress={() => { void store.load(); }} />
        {loading && <Text accessibilityLiveRegion="polite" style={styles.notice}>Consultando al servidor…</Text>}
        {state.kind === 'error' && <View style={styles.notice}><Text accessibilityLiveRegion="assertive" style={styles.copy}>{state.message}</Text>
          <Text style={styles.copy}>Lectura no actualizada. No se muestran datos anteriores.</Text></View>}
        {state.kind === 'ready' && <Text accessibilityLiveRegion="polite" style={styles.copy}>Consultado a las {state.readAt}. Volvé a actualizar para ver cambios.</Text>}
        {page?.next && <Button title="Página siguiente" onPress={() => { if (state.query.kind !== 'detail') void store.load({ kind: state.query.kind, after: page.next }); }} />}
        {state.query.kind !== 'detail' && state.query.after && <Button title="Primera página" onPress={first} />}
        {page?.products.length === 0 && <Text style={styles.notice}>{state.query.kind === 'low' ? 'No hay productos activos con bajo stock en esta página.' : 'No hay productos disponibles en esta página.'}</Text>}
        {detail && <View style={styles.card}>
          <Text accessibilityRole="header" style={styles.name}>{detail.name}</Text>
          <Text selectable style={styles.copy}>Código: {detail.code}</Text>
          <Text style={styles.copy}>{detail.active ? 'Activo' : 'Inactivo'}</Text>
          <Text style={styles.price}>{displayPrice(detail.price)}</Text>
          <Text style={styles.copy}>Precio final · IVA incluido</Text>
          <Text style={styles.stock}>Stock disponible: {detail.stock}</Text>
          <Text style={styles.copy}>Stock mínimo: {detail.minimumStock}</Text>
          <Text style={styles.copy}>{detail.description || 'Sin descripción.'}</Text>
        </View>}
      </View>}
      renderItem={({ item }) => <View style={styles.card}>
        <Text style={styles.name}>{item.name}</Text><Text style={styles.copy}>Código: {item.code}</Text>
        <Text style={styles.copy}>{item.active ? 'Activo' : 'Inactivo'}</Text>
        <Text style={styles.price}>{displayPrice(item.price)}</Text><Text style={styles.copy}>Precio final · IVA incluido</Text>
        <Text style={styles.stock}>Stock disponible: {item.stock}</Text>
        <Button title={`Ver detalle de ${item.code}`} onPress={() => { void store.load({ kind: 'detail', id: item.id }); }} />
      </View>}
      ListFooterComponent={<View style={styles.stack}>
        <Text style={styles.footer}>Proyecto académico · En desarrollo</Text>
      </View>} />
  </SafeAreaView>;
}
const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: '#f4f6f5' }, page: { padding: 24, gap: 16 }, stack: { gap: 14 },
  eyebrow: { fontSize: 11, letterSpacing: 1.8, color: '#466d62', fontWeight: '700' },
  heading: { fontSize: 30, fontWeight: '600', color: '#223b3a' }, copy: { color: '#596d67', fontSize: 15, lineHeight: 23 },
  name: { color: '#223b3a', fontSize: 21, fontWeight: '600' }, price: { color: '#226d60', fontSize: 20, fontWeight: '600' },
  stock: { color: '#223b3a', fontSize: 17, fontWeight: '600' }, actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  card: { borderRadius: 16, backgroundColor: '#fff', borderWidth: 1, borderColor: '#dce5df', padding: 20, gap: 12 },
  button: { minHeight: 48, borderRadius: 8, padding: 13, borderWidth: 1, borderColor: '#226d60', backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  buttonText: { color: '#226d60', fontSize: 16, fontWeight: '600' }, dim: { opacity: 0.5 },
  notice: { color: '#43574d', backgroundColor: '#eaf0e2', padding: 12, borderRadius: 6, fontSize: 15, lineHeight: 23 },
  footer: { fontSize: 12, color: '#66796f', textAlign: 'center', paddingVertical: 20 },
});
