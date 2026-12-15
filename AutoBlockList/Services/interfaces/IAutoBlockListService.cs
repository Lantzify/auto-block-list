using AutoBlockList.Constants;
using AutoBlockList.Dtos;
using Umbraco.Cms.Core.Models;

namespace AutoBlockList.Services.interfaces
{
    public interface IAutoBlockListService
    {
        IEnumerable<IDataType> GetDataTypesInContentType(IContentType contentType);
        void TransferContent(int id);
        /// <summary>
        /// Converts the page and returns its report line. The default runs <see cref="TransferContent"/>
        /// and reports success unless it throws, for implementers written before this existed.
        /// It can't detect a failure that <see cref="TransferContent"/> swallowed.
        /// </summary>
        ConvertReport ConvertContent(int id)
        {
            TransferContent(id);
            return new ConvertReport { Task = ConvertRunner.PageTask(id.ToString()), Status = AutoBlockListConstants.Status.Success, IsItem = true };
        }
		string ConvertPropertyValueToBlockList(IProperty property, string? culture = null);
		/// <summary>Also reports an element type that couldn't be found. The default can't know, so it reports none.</summary>
		string ConvertPropertyValueToBlockList(IProperty property, string? culture, out string? missingElementTypeAlias)
		{
			missingElementTypeAlias = null;
			return ConvertPropertyValueToBlockList(property, culture);
		}
		string GetNameFormatting();
        string GetAliasFormatting();
        bool GetSaveAndPublishSetting();
        string GetBlockListEditorSize();
        ConvertReport ConvertNCDataType(int id);
        ConvertReport AddDataTypeToContentType(IContentType contentType, IDataType ncDataType);
		IDataType? CreateBLDataType(IDataType ncDataType);
        PropertyType? MapPropertyType(IPropertyType propertyType, IDataType ncDataType, IDataType blDataType);
        IEnumerable<CustomDisplayDataType> GetAllDataTypesWithAlias(string alias);
        IEnumerable<IContentType> GetElementContentTypesFromDataType(IDataType dataType);
        bool HasBLContent(IContent item);
        IEnumerable<IPropertyType> GetPropertyTypes(IContentType contentType);
        IEnumerable<int> GetComposedOf(IEnumerable<int> ids);
    }
}
