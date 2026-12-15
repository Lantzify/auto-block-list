using Newtonsoft.Json;
using Umbraco.Cms.Core;
using AutoBlockList.Dtos;
using Umbraco.Extensions;
using AutoBlockList.Helpers;
using AutoBlockList.Constants;
using Umbraco.Cms.Core.Models;
using Umbraco.Cms.Core.Strings;
using Umbraco.Cms.Core.Services;
using AutoBlockList.Dtos.BlockList;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Umbraco.Cms.Core.Serialization;
using Umbraco.Cms.Core.PropertyEditors;
using AutoBlockList.Services.interfaces;
using static Umbraco.Cms.Core.Constants;
using DataType = Umbraco.Cms.Core.Models.DataType;
using static Umbraco.Cms.Core.PropertyEditors.BlockListConfiguration;

namespace AutoBlockList.Services
{
    public class AutoBlockListService : IAutoBlockListService
    {
		private readonly ILogger<AutoBlockListService> _logger;
        private readonly IContentService _contentService;
		private readonly IAutoBlockListContext _hubContext;
		private readonly IDataTypeService _dataTypeService;
        private readonly IShortStringHelper _shortStringHelper;
        private readonly IContentTypeService _contentTypeService;
        private readonly IDataValueEditorFactory _dataValueEditorFactory;
        private readonly PropertyEditorCollection _propertyEditorCollection;
        private readonly IOptions<AutoBlockListSettings> _autoBlockListSettings;
        private readonly IConfigurationEditorJsonSerializer _configurationEditorJsonSerializer;

        public AutoBlockListService(ILogger<AutoBlockListService> logger,
			IContentService contentService,
			IAutoBlockListContext hubContext,
            IDataTypeService dataTypeService,
            IShortStringHelper shortStringHelper,
            IContentTypeService contentTypeService,
            IDataValueEditorFactory dataValueEditorFactory,
            PropertyEditorCollection propertyEditorCollection,
            IOptions<AutoBlockListSettings> autoBlockListSettings,
            IConfigurationEditorJsonSerializer configurationEditorJsonSerializer)
        {
            _logger = logger;
            _contentService = contentService;
			_hubContext = hubContext;
			_dataTypeService = dataTypeService;
            _shortStringHelper = shortStringHelper;
            _contentTypeService = contentTypeService;
            _dataValueEditorFactory = dataValueEditorFactory;
            _propertyEditorCollection = propertyEditorCollection;
			_autoBlockListSettings = autoBlockListSettings;
            _configurationEditorJsonSerializer = configurationEditorJsonSerializer;
        }

        public string GetNameFormatting() => _autoBlockListSettings.Value.NameFormatting;
        public string GetAliasFormatting() => _autoBlockListSettings.Value.AliasFormatting;
        public bool GetSaveAndPublishSetting() => _autoBlockListSettings.Value.SaveAndPublish;
        public string GetBlockListEditorSize() => _autoBlockListSettings.Value.BlockListEditorSize;

        public IDataType? CreateBLDataType(IDataType ncDataType)
        {
            var ncConfig = ncDataType.Configuration as NestedContentConfiguration;

            var blDataType = new DataType(new DataEditor(_dataValueEditorFactory), _configurationEditorJsonSerializer)
            {
                Editor = _propertyEditorCollection.First(x => x.Alias == PropertyEditors.Aliases.BlockList),
                CreateDate = DateTime.Now,
                Name = string.Format(GetNameFormatting(), ncDataType.Name),
                Configuration = new BlockListConfiguration()
                {
                    ValidationLimit = new NumberRange()
                    {
                        Max = ncConfig?.MaxItems,
                        Min = ncConfig?.MinItems
                    },
                },
            };

            var blConfig = blDataType.Configuration as BlockListConfiguration;
            var blocks = new List<BlockConfiguration>();

            foreach (var ncContentType in ncConfig.ContentTypes)
            {
                blocks.Add(new BlockConfiguration()
                {
                    Label = _autoBlockListSettings.Value.ConvertLabelsToUfm ? LabelHelper.ToUfm(ncContentType.Template) : ncContentType.Template,
                    EditorSize = GetBlockListEditorSize(),
                    ContentElementTypeKey = _contentTypeService.Get(ncContentType.Alias).Key
                });
            }

            blConfig.Blocks = blocks.ToArray();

            return blDataType;
        }

		public ConvertReport ConvertNCDataType(int id)
		{
			var convertReport = new ConvertReport()
			{
				Task = string.Format("Converting NC data type with id {0} to Block list", id),
			};

			try
			{
				IDataType dataType = _dataTypeService.GetDataType(id);
				convertReport.Task = string.Format("Converting '{0}' to Block list", dataType.Name);

                _hubContext.Client?.UpdateItem(convertReport.Task);

				var blDataType = CreateBLDataType(dataType);
				var existingDataType = _dataTypeService.GetDataType(blDataType.Name);

				if (blDataType.Name != existingDataType?.Name)
				{
					_dataTypeService.Save(blDataType);

					// Save returns nothing and a notification handler can cancel it, so check it got an Id.
					if (!blDataType.HasIdentity)
					{
						_logger.LogWarning("Saving the Block list data type '{Name}' did nothing, a DataTypeSavingNotification handler probably cancelled it.", blDataType.Name);

						convertReport.ErrorMessage = AutoBlockListConstants.CheckLogs;
						convertReport.Status = AutoBlockListConstants.Status.Failed;

						_hubContext.Client?.AddReport(convertReport);
						return convertReport;
					}

					convertReport.Status = AutoBlockListConstants.Status.Success;

					_hubContext.Client?.AddReport(convertReport);
					return convertReport;
				}

				convertReport.Status = AutoBlockListConstants.Status.Skipped;

				_hubContext.Client?.AddReport(convertReport);

				return convertReport;
			}
			catch (Exception ex)
			{
				_logger.LogError(ex, string.Format("Failed to convert NC with id '{0}' to block list.", id));

				convertReport.ErrorMessage = AutoBlockListConstants.CheckLogs;
				convertReport.Status = AutoBlockListConstants.Status.Failed;

				_hubContext.Client?.AddReport(convertReport);

				return convertReport;
			}
		}

		public ConvertReport AddDataTypeToContentType(IContentType contentType, IDataType ncDataType)
		{
			var blDataType = _dataTypeService.GetDataType(string.Format(GetNameFormatting(), ncDataType.Name));
			var convertReport = new ConvertReport()
			{
				Task = string.Format("Adding data type '{0}' to document type '{1}'", blDataType.Name, contentType.Name),
				Status = AutoBlockListConstants.Status.Failed
			};

			_hubContext.Client?.UpdateItem(convertReport.Task);

			try
			{
				var targets = new List<IContentType> { contentType };
				targets.AddRange(contentType.CompositionIds().Select(x => _contentTypeService.Get(x)).OfType<IContentType>());

				foreach (var target in targets)
				{
					var propertyTypes = target.PropertyTypes
						.Where(x => x.DataTypeId == ncDataType.Id)
						.ToList();

					var added = false;

					foreach (var propertyType in propertyTypes)
					{
						if (target.PropertyTypeExists(string.Format(GetAliasFormatting(), propertyType.Alias)))
						{
							convertReport.Status = AutoBlockListConstants.Status.Skipped;
							continue;
						}

						var propertyGroup = target.PropertyGroups.FirstOrDefault(x => x.Id == propertyType.PropertyGroupId.Value);
						if (propertyGroup == null)
							continue;

						if (SortHelper.InsertPropertyTypeAfter(target,
							propertyGroup,
							propertyType.Alias,
							MapPropertyType(propertyType, ncDataType, blDataType)))
						{
							added = true;
						}
					}

					if (!added)
						continue;

					_contentTypeService.Save(target);
					convertReport.Status = AutoBlockListConstants.Status.Success;
				}
			}
			catch (Exception ex)
			{
				_logger.LogError(ex, "Failed to add block list to document type");
				convertReport.ErrorMessage = AutoBlockListConstants.CheckLogs;
				convertReport.Status = AutoBlockListConstants.Status.Failed;
			}

			_hubContext.Client?.AddReport(convertReport);

			return convertReport;
		}

		public IEnumerable<CustomDisplayDataType> GetAllDataTypesWithAlias(string alias)
        {
            var dataTypes = new List<CustomDisplayDataType>();
            foreach (var dataType in _dataTypeService.GetAll().Where(x => x.EditorAlias == alias))
                dataTypes.Add(new CustomDisplayDataType()
                {
                    Id = dataType.Id,
                    Name = dataType.Name,
                    Icon = dataType.Editor?.Icon
                });

            return dataTypes;
        }

		/// <summary>
		/// Converts the page via <see cref="ConvertContent"/>. It no longer reports the page over the hub
		/// and no longer throws on a failed save; the outcome is returned through ConvertContent's report line.
		/// </summary>
		public void TransferContent(int id) => ConvertContent(id);

		public ConvertReport ConvertContent(int id)
		{
			var pageReport = new ConvertReport()
			{
				Task = ConvertRunner.PageTask(id.ToString()),
				Status = AutoBlockListConstants.Status.Failed,
				IsItem = true
			};

			try
			{
				var node = _contentService.GetById(id);
				if (node == null)
				{
					pageReport.ErrorMessage = string.Format("Failed to find node with id {0}", id);
					return pageReport;
				}

				pageReport.Task = ConvertRunner.PageTask(node.Name ?? id.ToString());

				var copied = false;
				string? missingElementType = null;

				var allNCProperties = node.Properties.Where(x => x.PropertyType.PropertyEditorAlias == PropertyEditors.Aliases.NestedContent).ToList();

				foreach (var ncProperty in allNCProperties)
				{
					if (ncProperty.PropertyType.VariesByCulture())
					{
						foreach (var culture in node.AvailableCultures)
						{
							var report = new ConvertReport()
							{
								Task = string.Format("Converting '{0}' for culture '{1}' to block list content", ncProperty.PropertyType.Name, culture),
								Status = AutoBlockListConstants.Status.Failed
							};

							_hubContext.Client?.UpdateItem(report.Task);

							try
							{
								var value = ConvertPropertyValueToBlockList(ncProperty, culture, out var missingAlias);
								missingElementType ??= missingAlias;
								if (!string.IsNullOrEmpty(value))
								{
									node.SetValue(string.Format(GetAliasFormatting(), ncProperty.Alias), value, culture);
									copied = true;
									report.Status = AutoBlockListConstants.Status.Success;
								}
								else
								{
									report.Status = AutoBlockListConstants.Status.Skipped;
								}
							}
							catch (Exception ex)
							{
								_logger.LogError(ex, "Failed to convert content '{0}' for culture '{1}' to block list", ncProperty.PropertyType.Name, culture);
								report.ErrorMessage = AutoBlockListConstants.CheckLogs;
							}

							_hubContext.Client?.AddReport(report);
						}
					}
					else
					{
						var report = new ConvertReport()
						{
							Task = string.Format("Converting '{0}' to block list content", ncProperty.PropertyType.Name),
							Status = AutoBlockListConstants.Status.Failed
						};

						_hubContext.Client?.UpdateItem(report.Task);

						try
						{
							var value = ConvertPropertyValueToBlockList(ncProperty, null, out var missingAlias);
							missingElementType ??= missingAlias;
							if (!string.IsNullOrEmpty(value))
							{
								node.SetValue(string.Format(GetAliasFormatting(), ncProperty.Alias), value);
								copied = true;
								report.Status = AutoBlockListConstants.Status.Success;
							}
							else
							{
								report.Status = AutoBlockListConstants.Status.Skipped;
							}
						}
						catch (Exception ex)
						{
							_logger.LogError(ex, "Failed to convert content '{0}' to block list", ncProperty.PropertyType.Name);
							report.ErrorMessage = AutoBlockListConstants.CheckLogs;
						}

						_hubContext.Client?.AddReport(report);
					}
				}

				if (missingElementType != null)
				{
					pageReport.ErrorMessage = string.Format("Element type '{0}' not found. {1}", missingElementType, AutoBlockListConstants.CheckLogs);
					return pageReport;
				}

				if (!copied)
				{
					pageReport.Status = AutoBlockListConstants.Status.Skipped;
					pageReport.ErrorMessage = "No nested content to copy";
					return pageReport;
				}

				if (!_contentService.SaveConverted(node, GetSaveAndPublishSetting()))
				{
					pageReport.ErrorMessage = PageSaveHelper.SaveCancelledMessage;
					return pageReport;
				}

				pageReport.Status = AutoBlockListConstants.Status.Success;
			}
			catch (Exception ex)
			{
				_logger.LogError(ex, "Failed to convert page with id '{0}' to block list", id);
				pageReport.ErrorMessage = AutoBlockListConstants.CheckLogs;
				pageReport.Status = AutoBlockListConstants.Status.Failed;
			}

			return pageReport;
		}

		public string ConvertPropertyValueToBlockList(IProperty property, string? culture = null)
			=> ConvertPropertyValueToBlockList(property, culture, out _);

		public string ConvertPropertyValueToBlockList(IProperty property, string? culture, out string? missingElementTypeAlias)
		{
			missingElementTypeAlias = null;
			var value = property.GetValue(culture);
			if (value == null)
				return string.Empty;

			var ncValues = JsonConvert.DeserializeObject<IEnumerable<Dictionary<string, string>>>(value.ToString());
			var contentData = ConvertNCDataToBLData(ncValues, out missingElementTypeAlias);

			return contentData == null ? string.Empty : SerializeBlockList(contentData);
		}

        private static string SerializeBlockList(List<Dictionary<string, string>> contentData)
        {
            var contentUdiList = contentData
                .Select(x => new Dictionary<string, string> { { "contentUdi", x["udi"] } })
                .ToList();

            return JsonConvert.SerializeObject(new BlockList()
            {
                layout = new BlockListUdi(contentUdiList, new List<Dictionary<string, string>>()),
                contentData = contentData,
                settingsData = new List<Dictionary<string, string>>()
            });
        }

        private List<Dictionary<string, string>> ConvertNCDataToBLData(IEnumerable<Dictionary<string, string>> ncValues, out string? missingElementTypeAlias)
        {
            missingElementTypeAlias = null;
            if (ncValues == null)
                return null;

            var contentData = new List<Dictionary<string, string>>();

            foreach (var ncValue in ncValues)
            {
                var rawContentType = ncValue.FirstOrDefault(x => x.Key == "ncContentTypeAlias").Value;
                var contentType = string.IsNullOrEmpty(rawContentType) ? null : _contentTypeService.Get(rawContentType);

                if (contentType == null)
                {
                    _logger.LogError("Could not find Nested Content element type '{0}'", rawContentType);
                    missingElementTypeAlias = rawContentType;
                    return null;
                }

                var content = new Dictionary<string, string>
                {
                    {"contentTypeKey", contentType.Key.ToString() },
                    {"udi", new GuidUdi("element", Guid.NewGuid()).ToString() },
                };

                foreach (var value in ncValue.Where(x => !AutoBlockListConstants.DefaultNC.Contains(x.Key)))
                {
                    var elementProperty = contentType.CompositionPropertyTypes.FirstOrDefault(x => x.Alias == value.Key);

                    if (elementProperty?.PropertyEditorAlias != PropertyEditors.Aliases.NestedContent
                        || string.IsNullOrWhiteSpace(value.Value))
                    {
                        content.Add(value.Key, value.Value);
                        continue;
                    }

                    var nestedNCValues = JsonConvert.DeserializeObject<IEnumerable<Dictionary<string, string>>>(value.Value);
                    var nestedContentData = ConvertNCDataToBLData(nestedNCValues, out var nestedMissing);
                    missingElementTypeAlias ??= nestedMissing;

                    if (nestedContentData == null)
                    {
                        content.Add(value.Key, value.Value);
                        continue;
                    }

                    content.Add(string.Format(GetAliasFormatting(), value.Key), SerializeBlockList(nestedContentData));
                }

                contentData.Add(content);
            }

            return contentData;
        }


        public PropertyType? MapPropertyType(IPropertyType propertyType, IDataType ncDataType, IDataType blDataType)
        {
            return new PropertyType(_shortStringHelper, ncDataType)
            {
                DataTypeId = blDataType.Id,
                DataTypeKey = blDataType.Key,
                PropertyEditorAlias = blDataType.EditorAlias,
                ValueStorageType = ncDataType.DatabaseType,
                Name = propertyType.Name,
                Alias = string.Format(GetAliasFormatting(), propertyType.Alias),
                CreateDate = DateTime.Now,
                Description = propertyType.Description,
                Mandatory = propertyType.Mandatory,
                MandatoryMessage = propertyType.MandatoryMessage,
                ValidationRegExp = propertyType.ValidationRegExp,
                ValidationRegExpMessage = propertyType.ValidationRegExpMessage,
                Variations = propertyType.Variations,
                LabelOnTop = propertyType.LabelOnTop,
                PropertyGroupId = propertyType.PropertyGroupId,
                SupportsPublishing = propertyType.SupportsPublishing,
                SortOrder = propertyType.SortOrder,
            };
		}

        public IEnumerable<IDataType> GetDataTypesInContentType(IContentType contentType)
        {
            var dataTypes = new List<IDataType>();
            var propertyTypes = GetPropertyTypes(contentType);


            foreach (var propertyType in propertyTypes)
            {
                var dataType = _dataTypeService.GetDataType(propertyType.DataTypeId);

                if (dataType != null)
                {
                    dataTypes.Add(dataType);
                    var ncConfig = dataType.Configuration as NestedContentConfiguration;
                    foreach (var ncContentType in ncConfig.ContentTypes)
                    {
                        var nestedContentType = _contentTypeService.Get(ncContentType.Alias);
                        if (nestedContentType != null)
                            dataTypes.AddRange(GetDataTypesInContentType(nestedContentType));   
                    }
                }
            }

            return dataTypes.DistinctBy(x => x.Id);
        }

		public IEnumerable<int> GetComposedOf(IEnumerable<int> ids)
		{
			var contentTypes = new List<int>();

			foreach (int id in ids)
				contentTypes.AddRange(_contentTypeService.GetComposedOf(id).Select(x => x.Id));

			return contentTypes;
		}

		public IEnumerable<IPropertyType> GetPropertyTypes(IContentType contentType)
        {
            var propertyTypes = new List<IPropertyType>();
            propertyTypes.AddRange(contentType.PropertyTypes.Where(x => x.PropertyEditorAlias == PropertyEditors.Aliases.NestedContent));

            if (contentType.CompositionPropertyTypes.Any())
                propertyTypes.AddRange(contentType.CompositionPropertyTypes.Where(x => x.PropertyEditorAlias == PropertyEditors.Aliases.NestedContent));

            return propertyTypes.DistinctBy(x => x.Id);
        }

        public IEnumerable<IContentType> GetElementContentTypesFromDataType(IDataType dataType)
        {
            var contentTypes = new List<IContentType>();

            var usages = _dataTypeService.GetReferences(dataType.Id);

            foreach (var entityType in usages.Where(x => x.Key.EntityType == UmbracoObjectTypes.DocumentType.GetUdiType()))
            {
                var contentType = _contentTypeService.Get(((GuidUdi)entityType.Key).Guid);

                if (contentType != null && contentType.IsElement)
                    contentTypes.Add(contentType);
            }

            return contentTypes;
        }

        public bool HasBLContent(IContent item)
        {
            var ok = new List<bool>();

            var ncProperties = item.Properties.Where(x => x.PropertyType.PropertyEditorAlias == PropertyEditors.Aliases.NestedContent);

            foreach (var property in ncProperties)
            {
                var blProperty = item.Properties.FirstOrDefault(x => x.Alias == string.Format(GetAliasFormatting(), property.Alias));
                if (blProperty != null)
                {
                    if (property.PropertyType.VariesByCulture())
                    {
                        foreach (var language in item.AvailableCultures)
                        {
                            var ncValue = property.GetValue(language);
                            var blValue = blProperty.GetValue(language);

                            ok.Add(ncValue != null && blValue != null || ncValue == null && blValue == null);
                        }
                    }
                    else
                    {
                        var ncValue = property.GetValue();
                        var blValue = blProperty.GetValue();

                        ok.Add(ncValue != null && blValue != null || ncValue == null && blValue == null);
                    }
                }
                else
                {
                    ok.Add(false);
                }
            }

            return ok.All(x => x);
        }
    }
}