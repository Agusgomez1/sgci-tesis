import { Pressable, StyleSheet, Text, View } from 'react-native';
import { colors } from './theme';

export function ListHeader({ title, onBack, refresh, disabled }: {
  title: string; onBack: () => void; refresh: () => void; disabled: boolean;
}) {
  return <View>
    <View style={styles.actions}>
      <Pressable accessibilityRole="button" accessibilityLabel="Volver a mi cuenta" onPress={onBack} style={styles.action}>
        <Text style={styles.link}>‹ Mi cuenta</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="Actualizar consulta" onPress={refresh}
        disabled={disabled} accessibilityState={{ disabled }} style={styles.action}>
        <Text style={[styles.link, disabled && styles.disabled]}>Actualizar</Text>
      </Pressable>
    </View>
    <Text accessibilityRole="header" style={styles.title}>{title}</Text>
  </View>;
}

export function CommercialRow({ title, amount, description, testID, onPress }: {
  title: string; amount: string; description: string; testID: string; onPress: () => void;
}) {
  return <Pressable accessibilityRole="button" accessibilityHint="Abrir detalle" testID={testID}
    accessibilityLabel={`${title}. ${amount}. ${description}`}
    style={({ pressed }) => [styles.row, pressed && styles.pressed]} onPress={onPress}>
    <View style={styles.body}>
      <View style={styles.main}>
        <Text style={styles.name}>{title}</Text>
        <Text style={styles.amount}>{amount}</Text>
      </View>
      <Text style={styles.description}>{description}</Text>
    </View>
    <Text accessible={false} style={styles.arrow}>›</Text>
  </Pressable>;
}

const styles = StyleSheet.create({
  actions: { flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap' },
  action: { minHeight: 48, minWidth: 48, justifyContent: 'center' },
  link: { color: colors.primary, fontSize: 16, fontWeight: '600' },
  disabled: { color: colors.muted },
  title: { fontSize: 26, fontWeight: '700', color: colors.navy },
  row: { flexDirection: 'row', alignItems: 'center', backgroundColor: colors.paper, borderRadius: 9,
    borderWidth: 1, borderColor: colors.border, paddingHorizontal: 12, paddingVertical: 10, gap: 8, minHeight: 56 },
  pressed: { backgroundColor: colors.tint, borderColor: colors.primary },
  body: { flex: 1, gap: 4 },
  main: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', columnGap: 8, rowGap: 3 },
  name: { color: colors.navy, fontSize: 16, fontWeight: '600' },
  amount: { color: colors.primary, fontSize: 16, fontWeight: '700' },
  description: { color: colors.muted, fontSize: 14 },
  arrow: { color: colors.primary, fontSize: 22 },
});
