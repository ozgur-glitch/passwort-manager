import 'react-native-get-random-values';
import React, { useState, useEffect, useRef } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  FlatList,
  TextInput,
  Modal,
  SafeAreaView,
  StatusBar,
  ScrollView,
  Switch,
  Alert,
  Linking,
  Clipboard,
  Platform,
  BackHandler,
  Image,
  Dimensions,
  ActivityIndicator
} from 'react-native';
import * as LocalAuthentication from 'expo-local-authentication';
import * as FileSystem from 'expo-file-system';
import * as DocumentPicker from 'expo-document-picker';
import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  encryptBackupPayload,
  decryptBackupPayload,
  encryptWithMasterKey,
  decryptWithMasterKey,
  createPinVerifier,
  verifyPinVerifier
} from './backupCrypto';

const HEADER_BANNER = require('./header.png');
const { width: SCREEN_WIDTH } = Dimensions.get('window');

const SECURE_MASTER_KEY_ALIAS = 'vault_master_key_v1';
const SECURE_PIN_ALIAS = 'vault_pin_verifier_v1';
const STORAGE_PASSWORDS_ENC_KEY = '@passwords_enc_v1';
const STORAGE_PASSWORDS_LEGACY_KEY = '@passwords_key';

const DEFAULT_PASSWORDS = [
  {
    id: '1',
    title: 'E-Mail Account',
    username: 'max.mustermann@example.com',
    password: 'Password123!',
    link: 'https://mail.example.com',
    lastChanged: '14.11.2026',
    isTrusted: false,
    subTasks: [{ id: 's1', name: 'Wiederherstellungs-PIN', note: '1234' }]
  },
  {
    id: '2',
    title: 'Bank-PIN',
    username: '123456',
    password: '1234',
    link: '',
    lastChanged: '01.01.2020',
    isTrusted: true,
    subTasks: []
  }
];

export default function App() {
  const [isLocked, setIsLocked] = useState(true);
  const [autoLockMinutes, setAutoLockMinutes] = useState('5');
  const inactivityTimerRef = useRef(null);

  const [masterKeyHex, setMasterKeyHex] = useState(null);
  const [hasPinConfigured, setHasPinConfigured] = useState(false);
  const [vaultDecryptError, setVaultDecryptError] = useState(false);

  const [pinModalVisible, setPinModalVisible] = useState(false);
  const [pinModalMode, setPinModalMode] = useState('verify'); // 'setup' | 'verify'
  const [pinInput, setPinInput] = useState('');
  const [pinConfirmInput, setPinConfirmInput] = useState('');
  const [pinError, setPinError] = useState('');
  const pinResolverRef = useRef(null);

  const [isDarkMode, setIsDarkMode] = useState(false);
  const [passwords, setPasswords] = useState([]);

  const [searchQuery, setSearchQuery] = useState('');
  const [activeAuditFilter, setActiveAuditFilter] = useState(null);
  const [expandedIds, setExpandedIds] = useState({});

  const [genLength, setGenLength] = useState('14');
  const [useSymbols, setUseSymbols] = useState(true);
  const [useNumbers, setUseNumbers] = useState(true);
  const [useUppercase, setUseUppercase] = useState(true);

  const [settingsTab, setSettingsTab] = useState('security');

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isGuideOpen, setIsGuideOpen] = useState(false);
  const [showPasswordId, setShowPasswordId] = useState(null);

  const [isBackupModalOpen, setIsBackupModalOpen] = useState(false);
  const [backupPassword, setBackupPassword] = useState('');
  const [backupPasswordConfirm, setBackupPasswordConfirm] = useState('');
  const [backupActionType, setBackupActionType] = useState(null);
  const [pendingImportUri, setPendingImportUri] = useState(null);
  const [isBackupProcessing, setIsBackupProcessing] = useState(false);

  const [editingId, setEditingId] = useState(null);
  const [title, setTitle] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [link, setLink] = useState('');
  const [lastChangedInput, setLastChangedInput] = useState('');
  const [subTasks, setSubTasks] = useState([]);
  const [isTrusted, setIsTrusted] = useState(false);

  const usernameRef = useRef(null);
  const linkRef = useRef(null);
  const dateRef = useRef(null);
  const passwordRef = useRef(null);

  const theme = isDarkMode ? darkTheme : lightTheme;

  const getOrCreateMasterKey = async () => {
    const existing = await SecureStore.getItemAsync(SECURE_MASTER_KEY_ALIAS);
    if (existing && /^[0-9a-fA-F]{64}$/.test(existing)) {
      return existing.toLowerCase();
    }
    const randomBytes = await Crypto.getRandomBytesAsync(32);
    const hex = Array.from(randomBytes)
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');
    await SecureStore.setItemAsync(SECURE_MASTER_KEY_ALIAS, hex, {
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY
    });
    return hex;
  };

  const requestPinAuth = (mode = 'verify') => {
    return new Promise((resolve) => {
      pinResolverRef.current = resolve;
      setPinModalMode(mode);
      setPinInput('');
      setPinConfirmInput('');
      setPinError('');
      setPinModalVisible(true);
    });
  };

  const cancelPinAuth = () => {
    setPinModalVisible(false);
    setPinInput('');
    setPinConfirmInput('');
    setPinError('');
    const resolver = pinResolverRef.current;
    pinResolverRef.current = null;
    if (resolver) resolver(false);
  };

  const submitPinAuth = async () => {
    const cleanPin = pinInput.trim();
    if (cleanPin.length < 4) {
      setPinError('Bitte gib eine PIN mit mindestens 4 Zeichen ein.');
      return;
    }

    try {
      if (pinModalMode === 'setup') {
        if (cleanPin !== pinConfirmInput.trim()) {
          setPinError('Die PINs stimmen nicht überein.');
          return;
        }
        const verifier = await createPinVerifier(cleanPin);
        await SecureStore.setItemAsync(SECURE_PIN_ALIAS, verifier, {
          keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY
        });
        setHasPinConfigured(true);
        setPinModalVisible(false);
        setPinInput('');
        setPinConfirmInput('');
        setPinError('');
        const resolver = pinResolverRef.current;
        pinResolverRef.current = null;
        if (resolver) resolver(true);
        return;
      }

      const storedVerifier = await SecureStore.getItemAsync(SECURE_PIN_ALIAS);
      if (!storedVerifier) {
        setPinModalMode('setup');
        setPinError('Noch keine App-PIN eingerichtet. Bitte lege jetzt eine fest.');
        return;
      }

      const valid = verifyPinVerifier(cleanPin, storedVerifier);
      if (!valid) {
        setPinError('Falsche App-PIN.');
        return;
      }

      setPinModalVisible(false);
      setPinInput('');
      setPinConfirmInput('');
      setPinError('');
      const resolver = pinResolverRef.current;
      pinResolverRef.current = null;
      if (resolver) resolver(true);
    } catch (e) {
      setPinError('PIN-Prüfung fehlgeschlagen.');
    }
  };

  const authenticateWithBiometrics = async (promptMessage = 'Identität bestätigen') => {
    try {
      const storedVerifier = await SecureStore.getItemAsync(SECURE_PIN_ALIAS);
      const pinExists = !!storedVerifier;
      setHasPinConfigured(pinExists);

      const hasHardware = await LocalAuthentication.hasHardwareAsync();
      const isEnrolled = await LocalAuthentication.isEnrolledAsync();

      if (hasHardware && isEnrolled) {
        const result = await LocalAuthentication.authenticateAsync({
          promptMessage,
          fallbackLabel: pinExists ? 'App-PIN verwenden' : 'Abbrechen',
          disableDeviceFallback: false,
        });
        if (result.success) return true;
        if (!pinExists) return false;
        return await requestPinAuth('verify');
      }

      return await requestPinAuth(pinExists ? 'verify' : 'setup');
    } catch (error) {
      return false;
    }
  };

  const resetCorruptedVault = async () => {
    Alert.alert(
      'Lokalen Tresor zurücksetzen?',
      'Die verschlüsselten Tresor-Daten in diesem Gerät sind beschädigt und werden gelöscht. Danach kannst du ein gültiges .enc-Backup importieren.',
      [
        { text: 'Abbrechen', style: 'cancel' },
        {
          text: 'Zurücksetzen',
          style: 'destructive',
          onPress: async () => {
            try {
              await AsyncStorage.removeItem(STORAGE_PASSWORDS_ENC_KEY);
              await AsyncStorage.removeItem(STORAGE_PASSWORDS_LEGACY_KEY);
              await SecureStore.deleteItemAsync(SECURE_MASTER_KEY_ALIAS);
              const newKey = await getOrCreateMasterKey();
              setMasterKeyHex(newKey);
              setPasswords(DEFAULT_PASSWORDS);
              const encrypted = await encryptWithMasterKey(JSON.stringify(DEFAULT_PASSWORDS), newKey);
              await AsyncStorage.setItem(STORAGE_PASSWORDS_ENC_KEY, encrypted);
              setVaultDecryptError(false);
              Alert.alert('Erledigt', 'Tresor wurde neu initialisiert.');
            } catch (e) {
              Alert.alert('Fehler', 'Zurücksetzen fehlgeschlagen: ' + e.message);
            }
          }
        }
      ]
    );
  };

  const loadStoredData = async () => {
    try {
      setVaultDecryptError(false);
      const keyHex = await getOrCreateMasterKey();
      setMasterKeyHex(keyHex);

      const storedVerifier = await SecureStore.getItemAsync(SECURE_PIN_ALIAS);
      setHasPinConfigured(!!storedVerifier);

      const storedEncPasswords = await AsyncStorage.getItem(STORAGE_PASSWORDS_ENC_KEY);
      const storedLegacyPasswords = await AsyncStorage.getItem(STORAGE_PASSWORDS_LEGACY_KEY);
      const storedAutoLock = await AsyncStorage.getItem('@autolock_key');
      const storedDarkMode = await AsyncStorage.getItem('@darkmode_key');

      if (storedEncPasswords) {
        const decryptedJson = await decryptWithMasterKey(storedEncPasswords, keyHex);
        const parsed = JSON.parse(decryptedJson);
        if (!Array.isArray(parsed)) {
          throw new Error('Tresor-Payload ist kein Array.');
        }
        setPasswords(parsed);
      } else if (storedLegacyPasswords) {
        const legacyList = JSON.parse(storedLegacyPasswords);
        if (!Array.isArray(legacyList)) {
          throw new Error('Legacy-Tresor ist ungültig.');
        }
        setPasswords(legacyList);
        const encrypted = await encryptWithMasterKey(JSON.stringify(legacyList), keyHex);
        await AsyncStorage.setItem(STORAGE_PASSWORDS_ENC_KEY, encrypted);
        await AsyncStorage.removeItem(STORAGE_PASSWORDS_LEGACY_KEY);
      } else {
        setPasswords(DEFAULT_PASSWORDS);
        const encrypted = await encryptWithMasterKey(JSON.stringify(DEFAULT_PASSWORDS), keyHex);
        await AsyncStorage.setItem(STORAGE_PASSWORDS_ENC_KEY, encrypted);
      }

      if (storedAutoLock !== null && storedAutoLock !== undefined) {
        setAutoLockMinutes(storedAutoLock);
      } else {
        await AsyncStorage.setItem('@autolock_key', '5');
      }

      if (storedDarkMode !== null && storedDarkMode !== undefined) {
        setIsDarkMode(JSON.parse(storedDarkMode));
      }
    } catch (error) {
      console.error('Fehler beim Laden der Daten:', error);
      setVaultDecryptError(true);
      Alert.alert(
        'Fehler',
        'Tresor konnte nicht entschlüsselt werden. Du kannst ein Backup importieren oder den lokalen Tresor zurücksetzen.'
      );
    }
  };

  useEffect(() => {
    (async () => {
      const success = await authenticateWithBiometrics('Tresor entsperren');
      if (success) {
        await loadStoredData();
        setIsLocked(false);
      }
    })();
  }, []);

  const savePasswordsToStorage = async (newPasswords) => {
    try {
      const keyHex = masterKeyHex || (await getOrCreateMasterKey());
      if (!masterKeyHex) setMasterKeyHex(keyHex);
      const encrypted = await encryptWithMasterKey(JSON.stringify(newPasswords), keyHex);
      await AsyncStorage.setItem(STORAGE_PASSWORDS_ENC_KEY, encrypted);
      await AsyncStorage.removeItem(STORAGE_PASSWORDS_LEGACY_KEY);
      setPasswords(newPasswords);
      setVaultDecryptError(false);
      return true;
    } catch (error) {
      console.error('Fehler beim Speichern der Passwörter:', error);
      Alert.alert('Fehler', 'Verschlüsseltes Speichern fehlgeschlagen.');
      return false;
    }
  };

  const handleResetAppPin = async () => {
    const ok = await requestPinAuth('setup');
    if (ok) {
      Alert.alert('Erfolg', 'Neue App-PIN wurde gespeichert.');
    }
  };

  const handleAutoLockChange = async (value) => {
    setAutoLockMinutes(value);
    try {
      await AsyncStorage.setItem('@autolock_key', value);
    } catch (error) {
      console.error('Fehler beim Speichern des Auto-Lock:', error);
    }
  };

  useEffect(() => {
    AsyncStorage.setItem('@darkmode_key', JSON.stringify(isDarkMode));
  }, [isDarkMode]);

  useEffect(() => {
    const backAction = () => {
      if (pinModalVisible) { cancelPinAuth(); return true; }
      if (isGuideOpen) { setIsGuideOpen(false); return true; }
      if (isSettingsOpen) { setIsSettingsOpen(false); return true; }
      if (isModalOpen) { setIsModalOpen(false); return true; }
      if (isBackupModalOpen && !isBackupProcessing) {
        closeBackupModal();
        return true;
      }
      return false;
    };
    const backHandler = BackHandler.addEventListener('hardwareBackPress', backAction);
    return () => backHandler.remove();
  }, [pinModalVisible, isGuideOpen, isSettingsOpen, isModalOpen, isBackupModalOpen, isBackupProcessing]);

  const toggleExpand = async (id) => {
    resetInactivityTimer();
    const isCurrentlyExpanded = !!expandedIds[id];

    if (!isCurrentlyExpanded) {
      const success = await authenticateWithBiometrics('Identität bestätigen, um Eintrag aufzuklappen');
      if (!success) {
        Alert.alert('Abgebrochen', 'Authentifizierung erforderlich.');
        return;
      }
    }

    setExpandedIds(prev => ({ ...prev, [id]: !prev[id] }));
  };

  const resetInactivityTimer = () => {
    if (isLocked) return;
    if (inactivityTimerRef.current) clearTimeout(inactivityTimerRef.current);
    const mins = parseFloat(autoLockMinutes) || 5;
    inactivityTimerRef.current = setTimeout(() => setIsLocked(true), mins * 60 * 1000);
  };

  useEffect(() => {
    resetInactivityTimer();
    return () => { if (inactivityTimerRef.current) clearTimeout(inactivityTimerRef.current); };
  }, [isLocked, autoLockMinutes]);

  const closeBackupModal = () => {
    if (isBackupProcessing) return;
    setBackupPassword('');
    setBackupPasswordConfirm('');
    setPendingImportUri(null);
    setBackupActionType(null);
    setIsBackupModalOpen(false);
  };

  const handleStartExport = () => {
    resetInactivityTimer();
    setBackupPassword('');
    setBackupPasswordConfirm('');
    setPendingImportUri(null);
    setBackupActionType('export');
    setIsBackupModalOpen(true);
  };

  const handleStartImport = async () => {
    resetInactivityTimer();
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ['application/json', '*/*'],
        copyToCacheDirectory: true,
      });
      if (!result.canceled && result.assets && result.assets.length > 0) {
        setPendingImportUri(result.assets[0].uri);
        setBackupPassword('');
        setBackupPasswordConfirm('');
        setBackupActionType('import');
        setIsBackupModalOpen(true);
      }
    } catch (error) {
      Alert.alert('Fehler', 'Dateiauswahl fehlgeschlagen: ' + error.message);
    }
  };

  const executeEncryptedExport = async () => {
    if (isBackupProcessing) return;
    const pwd = backupPassword.trim();
    const pwdConfirm = backupPasswordConfirm.trim();

    if (!pwd) {
      Alert.alert('Fehler', 'Bitte gib ein Passwort für das Backup ein.');
      return;
    }
    if (pwd.length < 10) {
      Alert.alert('Hinweis', 'Bitte verwende für verschlüsselte Backups mindestens 10 Zeichen.');
      return;
    }
    if (pwd !== pwdConfirm) {
      Alert.alert('Fehler', 'Die Passwörter stimmen nicht überein. Bitte überprüfe deine Eingabe.');
      return;
    }

    setIsBackupProcessing(true);
    try {
      const rawData = JSON.stringify({
        version: 1,
        exportedAt: new Date().toISOString(),
        passwords,
        autoLockMinutes,
        isDarkMode
      });
      const encryptedContent = await encryptBackupPayload(rawData, pwd);

      const timestamp = new Date().toISOString().replace(/[:/]/g, '-').slice(0, 19);
      const fileName = `secure_backup_${timestamp}.enc`;

      if (Platform.OS === 'android') {
        const permissions = await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
        if (permissions.granted) {
          const uri = await FileSystem.StorageAccessFramework.createFileAsync(
            permissions.directoryUri,
            fileName,
            'application/json'
          );
          await FileSystem.writeAsStringAsync(uri, encryptedContent, { encoding: FileSystem.EncodingType.UTF8 });
          closeBackupModal();
          Alert.alert('Erfolg', 'AES-256-GCM-Backup erfolgreich gespeichert.');
        }
      } else {
        const fileUri = `${FileSystem.documentDirectory}${fileName}`;
        await FileSystem.writeAsStringAsync(fileUri, encryptedContent, { encoding: FileSystem.EncodingType.UTF8 });
        closeBackupModal();
        Alert.alert('Erfolg', `AES-256-GCM-Backup erstellt unter:\n${fileUri}`);
      }
    } catch (error) {
      Alert.alert('Fehler', 'Export fehlgeschlagen: ' + error.message);
    } finally {
      setIsBackupProcessing(false);
    }
  };

  const executeEncryptedImport = async () => {
    if (isBackupProcessing) return;
    const pwd = backupPassword.trim();
    if (!pwd || !pendingImportUri) {
      Alert.alert('Fehler', 'Bitte gib das Passwort ein.');
      return;
    }

    setIsBackupProcessing(true);
    try {
      const fileContent = await FileSystem.readAsStringAsync(pendingImportUri, {
        encoding: FileSystem.EncodingType.UTF8,
      });

      if (!fileContent || fileContent.trim().length === 0) {
        Alert.alert('Fehler', 'Die ausgewählte Backup-Datei ist leer.');
        return;
      }

      let decryptedJson;
      try {
        decryptedJson = await decryptBackupPayload(fileContent.trim(), pwd);
      } catch (cryptoErr) {
        const msg = String(cryptoErr?.message || '');
        if (msg.toLowerCase().includes('format') || msg.toLowerCase().includes('json') || msg.toLowerCase().includes('version')) {
          Alert.alert('Fehler', 'Backup-Format nicht kompatibel (z. B. altes Backup oder beschädigte Datei).');
        } else {
          Alert.alert('Fehler', 'Wiederherstellung fehlgeschlagen. Passwort oder Datei prüfen.');
        }
        return;
      }

      const parsedData = JSON.parse(decryptedJson);
      if (!parsedData || !Array.isArray(parsedData.passwords)) {
        Alert.alert('Fehler', 'Ungültiges Datenformat im Backup.');
        return;
      }

      const saved = await savePasswordsToStorage(parsedData.passwords);
      if (!saved) return;

      if (parsedData.autoLockMinutes !== undefined) {
        const nextAutoLock = String(parsedData.autoLockMinutes);
        setAutoLockMinutes(nextAutoLock);
        await AsyncStorage.setItem('@autolock_key', nextAutoLock);
      }
      if (typeof parsedData.isDarkMode === 'boolean') {
        setIsDarkMode(parsedData.isDarkMode);
      }

      closeBackupModal();
      Alert.alert('Erfolg', 'Backup erfolgreich entschlüsselt und wiederhergestellt!');
    } catch (error) {
      Alert.alert('Fehler', 'Wiederherstellung fehlgeschlagen. Passwort oder Datei prüfen.');
    } finally {
      setIsBackupProcessing(false);
    }
  };

  const isPasswordWeak = (item) => {
    if (item.isTrusted) return false;
    return item.password.length < 8;
  };

  const calculatePasswordStrength = (pwd) => {
    if (!pwd) return { score: 0, label: 'Leer', color: '#CBD5E1' };
    let score = 0;
    if (pwd.length >= 8) score += 30;
    if (pwd.length >= 12) score += 20;
    if (/[A-Z]/.test(pwd)) score += 15;
    if (/[0-9]/.test(pwd)) score += 15;
    if (/[^A-Za-z0-9]/.test(pwd)) score += 20;
    if (score > 100) score = 100;

    let label = 'Schwach';
    let color = '#EF4444';
    if (score >= 40 && score < 70) { label = 'Mittel'; color = '#F59E0B'; }
    else if (score >= 70 && score < 100) { label = 'Stark'; color = '#3B82F6'; }
    else if (score === 100) { label = 'Sehr sicher'; color = '#10B981'; }

    return { score, label, color };
  };

  const isPasswordOlderThanOneYear = (item) => {
    if (item.isTrusted) return false;
    if (!item.lastChanged) return false;
    const parts = item.lastChanged.split('.');
    if (parts.length !== 3) return false;
    const day = parseInt(parts[0], 10);
    const month = parseInt(parts[1], 10) - 1;
    const year = parseInt(parts[2], 10);
    const lastDate = new Date(year, month, day);
    const diffTime = new Date() - lastDate;
    return diffTime / (1000 * 60 * 60 * 24) > 365;
  };

  const formatDateString = (input) => {
    const cleaned = input.replace(/\D/g, '');
    if (cleaned.length === 8) {
      return `${cleaned.substring(0, 2)}.${cleaned.substring(2, 4)}.${cleaned.substring(4, 8)}`;
    }
    const today = new Date();
    return `${String(today.getDate()).padStart(2, '0')}.${String(today.getMonth() + 1).padStart(2, '0')}.${today.getFullYear()}`;
  };

  const handleOpenAddModal = () => {
    resetInactivityTimer();
    setEditingId(null);
    setTitle('');
    setUsername('');
    setPassword('');
    setLink('');
    setLastChangedInput('');
    setSubTasks([]);
    setIsTrusted(false);
    setIsModalOpen(true);
  };

  const handleOpenEditModal = (item) => {
    resetInactivityTimer();
    setEditingId(item.id);
    setTitle(item.title);
    setUsername(item.username);
    setPassword(item.password);
    setLink(item.link || '');
    setLastChangedInput(item.lastChanged ? item.lastChanged.replace(/\./g, '') : '');
    setSubTasks(item.subTasks ? [...item.subTasks] : []);
    setIsTrusted(!!item.isTrusted);
    setIsModalOpen(true);
  };

  const handleSavePassword = async () => {
    resetInactivityTimer();
    if (!title || !password) {
      Alert.alert('Fehler', 'Bitte gib mindestens einen Titel und ein Passwort ein.');
      return;
    }

    const formattedDate = formatDateString(lastChangedInput);
    let updatedList = [...passwords];

    if (editingId) {
      updatedList = updatedList.map(item =>
        item.id === editingId
          ? { ...item, title, username, password, link, lastChanged: formattedDate, subTasks, isTrusted }
          : item
      );
    } else {
      updatedList.push({
        id: Date.now().toString(),
        title,
        username,
        password,
        link,
        lastChanged: formattedDate,
        subTasks,
        isTrusted
      });
    }

    updatedList.sort((a, b) => a.title.localeCompare(b.title, 'de', { sensitivity: 'base' }));

    const saved = await savePasswordsToStorage(updatedList);
    if (saved) setIsModalOpen(false);
  };

  const handleDeletePassword = async (id) => {
    const success = await authenticateWithBiometrics('Identität bestätigen, um Eintrag zu löschen');
    if (!success) {
      Alert.alert('Abgebrochen', 'Authentifizierung erforderlich.');
      return;
    }
    resetInactivityTimer();
    const updatedList = passwords.filter(item => item.id !== id);
    await savePasswordsToStorage(updatedList);
  };

  const generateRandomPassword = () => {
    resetInactivityTimer();
    let chars = 'abcdefghijklmnopqrstuvwxyz';
    if (useUppercase) chars += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    if (useNumbers) chars += '0123456789';
    if (useSymbols) chars += '!@#$%^&*()_+-=[]{}|;:,.<>?';

    const length = parseInt(genLength, 10) || 14;
    let result = '';
    for (let i = 0; i < length; i++) {
      result += chars.charAt(Math.floor(Math.random() * chars.length));
    }
    setPassword(result);
  };

  const copyToClipboard = (text, label) => {
    resetInactivityTimer();
    Clipboard.setString(text);
    Alert.alert('Kopiert!', `${label} wurde in die Zwischenablage kopiert.`);
  };

  const openLink = (url) => {
    resetInactivityTimer();
    if (!url) return;
    let formattedUrl = url;
    if (!url.startsWith('http://') && !url.startsWith('https://')) formattedUrl = 'https://' + url;
    Linking.openURL(formattedUrl).catch(() => Alert.alert('Fehler', 'Der Link konnte nicht geöffnet werden.'));
  };

  const addSubTaskField = () => {
    resetInactivityTimer();
    setSubTasks([...subTasks, { id: Date.now().toString(), name: '', note: '' }]);
  };

  const updateSubTask = (id, field, value) => {
    setSubTasks(subTasks.map(st => st.id === id ? { ...st, [field]: value } : st));
  };

  const removeSubTask = (id) => {
    setSubTasks(subTasks.filter(st => st.id !== id));
  };

  const getDuplicatePasswords = () => {
    const counts = {};
    passwords.forEach(p => {
      if (!p.isTrusted) {
        counts[p.password] = (counts[p.password] || 0) + 1;
      }
    });
    return Object.keys(counts).filter(pwd => counts[pwd] > 1);
  };

  const duplicateList = getDuplicatePasswords();
  const weakCount = passwords.filter(p => isPasswordWeak(p)).length;
  const oldPasswordCount = passwords.filter(p => isPasswordOlderThanOneYear(p)).length;

  const calculateSecurityHealthScore = () => {
    if (passwords.length === 0) return 100;

    let totalScore = 0;
    const maxScorePerItem = 100;

    passwords.forEach(item => {
      let itemScore = maxScorePerItem;

      if (!item.isTrusted) {
        if (isPasswordWeak(item)) itemScore -= 15;
        if (duplicateList.includes(item.password)) itemScore -= 10;
        if (isPasswordOlderThanOneYear(item)) itemScore -= 10;
      }

      if (itemScore < 0) itemScore = 0;
      totalScore += itemScore;
    });

    return Math.round(totalScore / passwords.length);
  };

  const healthScore = calculateSecurityHealthScore();
  const getHealthColor = (score) => {
    if (score >= 80) return '#10B981';
    if (score >= 50) return '#F59E0B';
    return '#EF4444';
  };

  const filteredPasswords = passwords.filter(item => {
    const matchesSearch =
      item.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (item.username && item.username.toLowerCase().includes(searchQuery.toLowerCase()));

    if (!matchesSearch) return false;
    if (activeAuditFilter === 'WEAK') return isPasswordWeak(item);
    if (activeAuditFilter === 'DUPLICATES') return duplicateList.includes(item.password);
    if (activeAuditFilter === 'OLD') return isPasswordOlderThanOneYear(item);
    return true;
  });

  const jumpToFilter = (type) => {
    resetInactivityTimer();
    setActiveAuditFilter(type);
    setIsSettingsOpen(false);
  };

  const getFilterBannerText = () => {
    if (activeAuditFilter === 'WEAK') return 'Schwache Passwörter';
    if (activeAuditFilter === 'DUPLICATES') return 'Doppelte Passwörter';
    if (activeAuditFilter === 'OLD') return 'Älter als 1 Jahr';
    return '';
  };

  const strengthInfo = calculatePasswordStrength(password);

  const renderPinModal = () => (
    <Modal visible={pinModalVisible} animationType="fade" transparent={true}>
      <View style={styles.modalOverlay}>
        <View style={[styles.modalContent, { backgroundColor: theme.cardBg }]}>
          <Text style={[styles.modalTitle, { color: theme.text }]}>
            {pinModalMode === 'setup' ? 'App-PIN festlegen' : 'App-PIN eingeben'}
          </Text>
          <Text style={[styles.subtextCustom, { color: theme.subtext, marginBottom: 14, fontSize: 13 }]}>
            {pinModalMode === 'setup'
              ? 'Keine Biometrie verfügbar/aktiv. Lege eine App-PIN (mind. 4 Zeichen) als Fallback fest.'
              : 'Bestätige deinen Zugriff mit deiner App-PIN.'}
          </Text>

          <TextInput
            placeholder="App-PIN"
            placeholderTextColor={theme.subtext}
            secureTextEntry
            keyboardType="numeric"
            style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.inputBg }]}
            value={pinInput}
            onChangeText={(t) => { setPinInput(t); setPinError(''); }}
          />

          {pinModalMode === 'setup' && (
            <TextInput
              placeholder="App-PIN wiederholen"
              placeholderTextColor={theme.subtext}
              secureTextEntry
              keyboardType="numeric"
              style={[styles.input, { color: theme.text, borderColor: theme.border, backgroundColor: theme.inputBg }]}
              value={pinConfirmInput}
              onChangeText={(t) => { setPinConfirmInput(t); setPinError(''); }}
            />
          )}

          {pinError ? (
            <Text style={{ color: '#EF4444', fontSize: 12, fontWeight: 'bold', marginBottom: 10 }}>
              {pinError}
            </Text>
          ) : null}

          <View style={styles.modalActions}>
            <TouchableOpacity style={[styles.btn, { backgroundColor: theme.border }]} onPress={cancelPinAuth}>
              <Text style={[styles.btnText, { color: theme.text }]}>Abbrechen</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.btn, { backgroundColor: theme.primary }]} onPress={submitPinAuth}>
              <Text style={[styles.btnText, { color: '#FFF' }]}>
                {pinModalMode === 'setup' ? 'PIN speichern' : 'Bestätigen'}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );

  if (isLocked) {
    return (
      <SafeAreaView style={[styles.container, { backgroundColor: theme.bg, justifyContent: 'center', alignItems: 'center', padding: 24 }]}>
        <StatusBar barStyle="light-content" translucent backgroundColor="transparent" />
        <View style={[styles.lockCard, { backgroundColor: theme.cardBg, borderColor: theme.border }]}>
          <Text style={{ fontSize: 40, textAlign: 'center', marginBottom: 12 }}>🛡️</Text>
          <Text style={[styles.modalTitle, { textAlign: 'center', color: theme.text }]}>Tresor gesperrt</Text>
          <Text style={[styles.subtextCustom, { color: theme.subtext, textAlign: 'center', marginBottom: 24, lineHeight: 20 }]}>
            {hasPinConfigured
              ? 'Authentifiziere dich per Biometrie oder App-PIN, um den Tresor zu öffnen.'
              : 'Bitte authentifiziere dich oder richte zuerst eine App-PIN als Fallback ein.'}
          </Text>
          <TouchableOpacity
            style={[styles.btnFull, { backgroundColor: theme.primary }]}
            onPress={async () => {
              const succ = await authenticateWithBiometrics('Tresor entsperren');
              if (succ) {
                await loadStoredData();
                setIsLocked(false);
              }
            }}
          >
            <Text style={{ color: '#FFF', fontWeight: 'bold', fontSize: 16 }}>Tresor entsperren</Text>
          </TouchableOpacity>
        </View>
        {renderPinModal()}
      </SafeAreaView>
    );
  }

  return (
    <View
      style={[styles.container, { backgroundColor: theme.bg }]}
      onTouchStart={resetInactivityTimer}
    >
      <StatusBar barStyle="light-content" translucent backgroundColor="transparent" />

      <View style={styles.bannerWrapper}>
        <Image
          source={HEADER_BANNER}
          style={styles.bannerImage}
          resizeMode="contain"
        />
      </View>

      {vaultDecryptError && (
        <View style={{ marginHorizontal: 16, marginTop: 12, padding: 12, borderRadius: 12, backgroundColor: '#FEE2E2', borderWidth: 1, borderColor: '#EF4444' }}>
          <Text style={{ color: '#991B1B', fontWeight: 'bold', fontSize: 13 }}>
            Tresor konnte nicht entschlüsselt werden.
          </Text>
          <View style={{ flexDirection: 'row', gap: 10, marginTop: 8 }}>
            <TouchableOpacity onPress={handleStartImport} style={{ backgroundColor: '#2563EB', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 }}>
              <Text style={{ color: '#FFF', fontWeight: 'bold', fontSize: 12 }}>Backup importieren</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={resetCorruptedVault} style={{ backgroundColor: '#EF4444', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 }}>
              <Text style={{ color: '#FFF', fontWeight: 'bold', fontSize: 12 }}>Tresor zurücksetzen</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {/* Rest der UI unverändert */}
      ...
    </View>
  );
}
