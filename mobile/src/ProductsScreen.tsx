import { CommercialRow, ListHeader } from './CommercialList';
import { SearchBox, Results, useListSearch } from './ListSearch';
import { validSearch } from './list-search';
import { colors } from './theme';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { FlatList, KeyboardAvoidingView, Pressable, StyleSheet, Text, View } from 'react-native';
import { createProductsApi, displayPrice, ProductsStore } from './products';
import type { Product } from './products';
import type { SessionStore } from './session';
import type { User } from './api';

function Button({ title, onPress, disabled = false, selected = false }: { title: string; onPress: () => void; disabled?: boolean; selected?: boolean }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ disabled, selected }} disabled={disabled}
    onPress={onPress} style={({ pressed }) => [styles.button, selected && { backgroundColor: colors.tint }, (pressed || disabled) && styles.dim]}>
    <Text style={styles.buttonText}>{title}</Text>
  </Pressable>;
}
export function ProductsScreen({ session, user, base, onBack, initialLow = false }: { session: SessionStore; user: User; base: string; onBack: () => void; initialLow?: boolean }) {
  const [store] = useState(() => {
    const api = createProductsApi(base);
    return new ProductsStore(query => session.read(token => api(token, query, user.role)));
  });
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [mode, setMode] = useState<'catalog' | 'low'>(initialLow && user.role === 'ADMINISTRADOR' ? 'low' : 'catalog');
  const search = useListSearch((q, after) => { void store.load({ kind: mode, after, q }); }, store.clear);
  const list = useRef<FlatList<Product>>(null);
  useEffect(() => { void store.load({ kind: initialLow && user.role === 'ADMINISTRADOR' ? 'low' : 'catalog', after: null, q: '' }); return store.dispose; }, [store, initialLow, user.role]);
  const showingDetail = state.query.kind === 'detail';
  useEffect(() => { list.current?.scrollToOffset({ offset: 0, animated: false }); }, [showingDetail]);
  const ready = state.kind === 'ready' ? state.data : null;
  const detail = ready?.kind === 'product' ? ready.product : null;
  const page = ready?.kind === 'page' ? ready : null;
  const loading = state.kind === 'loading';
  const select = (kind: 'low' | 'catalog') => {
    search.cancel();
    setMode(kind);
    if (validSearch(search.q)) void store.load({ kind, after: null, q: search.q.trim() });
  };
  return <KeyboardAvoidingView style={styles.safe} behavior="height">
    <FlatList ref={list} data={page?.products ?? []} keyExtractor={product => product.id} contentContainerStyle={styles.page} keyboardShouldPersistTaps="handled"
      ListHeaderComponent={<View style={styles.stack}>
        <ListHeader title={state.query.kind === 'detail' ? 'Detalle de producto' : mode === 'low' ? 'Bajo stock' : 'Productos'} onBack={onBack} disabled={loading || state.kind === 'idle'} refresh={() => { void store.load(); }} />
        {state.query.kind === 'detail' ?
          <Button title="Volver al listado" onPress={() => { void store.load({ kind: mode, after: search.after, q: search.q.trim() }); }} /> :
          <>
            {user.role === 'ADMINISTRADOR' && <View style={styles.actions}>
              <Button title="Catálogo" selected={mode === 'catalog'} onPress={() => select('catalog')} />
              <Button title="Bajo stock" selected={mode === 'low'} onPress={() => select('low')} />
            </View>}
            <SearchBox search={search} reveal={offset => list.current?.scrollToOffset({ offset, animated: false })}
            label="Buscar productos" hint="Nombre, código, barras o descripción" />
          </>}
        {loading && <Text accessibilityLiveRegion="polite" style={styles.notice}>Consultando al servidor…</Text>}
        {state.kind === 'error' && <View style={styles.notice}><Text accessibilityLiveRegion="assertive" style={{ color: colors.error }}>{state.message}</Text>
          <Text style={styles.copy}>Lectura no actualizada. No se muestran datos anteriores.</Text></View>}
        {state.kind === 'ready' && <Text accessibilityLiveRegion="polite" style={styles.copy}>Consultado a las {state.readAt}.</Text>}
        {page?.meta && <Results search={search} meta={page.meta} length={page.products.length} next={page.next} />}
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
      renderItem={({ item }) => <CommercialRow testID={`Ver detalle de ${item.code}`} title={item.name} amount={displayPrice(item.price)}
        description={`${item.code} · Stock disponible: ${item.stock}${item.active ? '' : ' · Inactivo'}`}
        onPress={() => { void store.load({ kind: 'detail', id: item.id }); }} />}
      />
  </KeyboardAvoidingView>;
}
const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.canvas }, page: { paddingHorizontal: 16, paddingBottom: 24, gap: 7 }, stack: { gap: 10 },
  copy: { color: colors.muted, fontSize: 15, lineHeight: 23 },
  name: { color: colors.ink, fontSize: 21, fontWeight: '600' }, price: { color: colors.primary, fontSize: 20, fontWeight: '600' },
  stock: { color: colors.ink, fontSize: 17, fontWeight: '600' }, actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  card: { borderRadius: 12, backgroundColor: colors.paper, borderWidth: 1, borderColor: colors.border, padding: 16, gap: 12 },
  button: { minHeight: 48, borderRadius: 8, padding: 11, borderWidth: 1, borderColor: colors.primary, backgroundColor: colors.paper, alignItems: 'center', justifyContent: 'center' },
  buttonText: { color: colors.primary, fontSize: 16, fontWeight: '600' }, dim: { opacity: 0.5 },
  notice: { color: colors.navy, backgroundColor: colors.tint, padding: 12, borderRadius: 6, fontSize: 15, lineHeight: 23 },
});
